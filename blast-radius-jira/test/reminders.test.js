/**
 * Tests for the daily reminders: who gets reminded, when, how often, and
 * what the comment says.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { findWaitingTeams, nextReminderNumber, createReminderJob, REMINDER_RULES } from '../src/reminders/reminders.js';
import { createStores, reminderKey } from '../src/storage/stores.js';
import { applyIssueKeys, acknowledge } from '../src/domain/pr-record.js';
import { createJiraApi } from '../src/jira/jira-api.js';
import { createMemoryKv } from './helpers/memory-kv.js';
import { createFakeJira } from './helpers/fake-jira.js';
import { demoRecord, REPOSITORY_UUID, CHECKOUT_OWNER, LEDGER_OWNER } from './helpers/demo.js';

/** The demo PR is first checked at this time (both teams start waiting). */
const CHECKED = new Date('2026-12-05T10:00:00Z');
const hoursLater = (hours) => new Date(CHECKED.getTime() + hours * 60 * 60 * 1000);

/** Demo PR #2 with CHK-1 (id 10002) and LED-1 (id 10003). */
function prRecord() {
  return applyIssueKeys(demoRecord({}, CHECKED), [
    { consumerId: null, issueKey: 'PAY-1', issueId: '10001' },
    { consumerId: 'checkout', issueKey: 'CHK-1', issueId: '10002' },
    { consumerId: 'ledger', issueKey: 'LED-1', issueId: '10003' },
  ], CHECKED);
}

const names = (waiting) => waiting.map((w) => w.team.team);

describe('who is waiting long enough', () => {
  test('nobody in the first 24 hours; both teams after a day', () => {
    assert.deepEqual(names(findWaitingTeams([prRecord()], hoursLater(23))), []);
    const waiting = findWaitingTeams([prRecord()], hoursLater(24));
    assert.deepEqual(names(waiting), ['Checkout', 'Ledger']);
    assert.equal(waiting[0].waitingDays, 1);
    assert.equal(findWaitingTeams([prRecord()], hoursLater(73))[0].waitingDays, 3);
  });

  test('a team that acknowledged is not reminded', () => {
    const { record } = acknowledge(prRecord(), 'ledger', LEDGER_OWNER, hoursLater(1));
    assert.deepEqual(names(findWaitingTeams([record], hoursLater(30))), ['Checkout']);
  });

  test('no work item id or no longer affected: no reminder', () => {
    const record = prRecord();
    record.teams[0].issueId = null;
    record.teams[1].active = false;
    assert.deepEqual(names(findWaitingTeams([record], hoursLater(30))), []);
  });

  test('a PR without activity for 14 days is left alone', () => {
    assert.equal(findWaitingTeams([prRecord()], hoursLater(14 * 24 - 1)).length, 2);
    assert.equal(findWaitingTeams([prRecord()], hoursLater(14 * 24)).length, 0);
  });

  test('records saved before pendingSince existed count from the first check', () => {
    const record = prRecord();
    record.teams = record.teams.map(({ pendingSince, ...rest }) => rest);
    assert.equal(findWaitingTeams([record], hoursLater(23)).length, 0);
    assert.equal(findWaitingTeams([record], hoursLater(25)).length, 2);
  });

  test('the longest wait comes first', () => {
    const older = prRecord();
    const newer = { ...prRecord(), pullRequestId: 3, teams: prRecord().teams.map((t) => ({ ...t, pendingSince: hoursLater(10).toISOString() })) };
    const waiting = findWaitingTeams([newer, older], hoursLater(40));
    assert.deepEqual(waiting.map((w) => w.record.pullRequestId), [2, 2, 3, 3]);
  });
});

describe('how often', () => {
  const team = prRecord().teams[0];
  const state = (sent, lastAtHours, fingerprint = team.fingerprint) => ({ fingerprint, sent, lastAt: hoursLater(lastAtHours).toISOString() });

  test('the first reminder, then one a day, at most 3 for the same changes', () => {
    assert.equal(nextReminderNumber(null, team, hoursLater(24)), 1);
    assert.equal(nextReminderNumber(state(1, 24), team, hoursLater(30)), 0, 'not twice in a day');
    assert.equal(nextReminderNumber(state(1, 24), team, hoursLater(24 + 20)), 2, 'a daily run a little early still counts');
    assert.equal(nextReminderNumber(state(2, 48), team, hoursLater(72)), 3);
    assert.equal(nextReminderNumber(state(3, 72), team, hoursLater(500)), 0, 'never more than 3');
  });

  test('new changes start over', () => {
    assert.equal(nextReminderNumber(state(3, 72, 'older-changes'), team, hoursLater(80)), 1);
  });
});

describe('the reminder job', () => {
  async function setup({ fail = () => null, rules } = {}) {
    const fakeJira = createFakeJira({
      existing: [
        { key: 'PAY-1', project: 'PAY' },
        { key: 'CHK-1', project: 'CHK' },
        { key: 'LED-1', project: 'LED' },
      ],
      fail,
    });
    const kv = createMemoryKv();
    const stores = createStores(kv);
    await stores.saveRecord(prRecord());
    const lines = [];
    let now = hoursLater(25);
    const job = createReminderJob({
      stores,
      jira: createJiraApi(fakeJira.request),
      now: () => now,
      logger: { info: (event, f) => lines.push({ event, ...f }), warn: (event, f) => lines.push({ event, ...f }) },
      ...(rules ? { rules } : {}),
    });
    return { job, stores, kv, fakeJira, lines, at: (hours) => (now = hoursLater(hours)) };
  }

  test('comments on each waiting team\'s work item, mentioning the owner', async () => {
    const { job, fakeJira, lines } = await setup();
    const run = await job.run();

    assert.deepEqual(run, { waiting: 2, sent: 2, notDue: 0, failed: 0, deferred: 0 });
    const checkout = JSON.stringify(fakeJira.byId('10002').comments[0]);
    assert.match(checkout, /⏰ Reminder 1 of 3: /);
    assert.ok(checkout.includes(`"id":"${CHECKOUT_OWNER}"`), 'the owner is @mentioned');
    assert.match(checkout, /Checkout has not acknowledged the Payments API changes in /);
    assert.match(checkout, /waiting 1 day\)/);
    assert.match(checkout, /ask the Blast Radius agent in Rovo to \\"acknowledge CHK-1\\"/);
    assert.ok(!checkout.includes('last automatic reminder'));
    assert.ok(JSON.stringify(fakeJira.byId('10003').comments[0]).includes(`"id":"${LEDGER_OWNER}"`));
    assert.equal(fakeJira.byId('10001').comments.length, 0, 'the provider work item gets no reminder');
    assert.ok(lines.some((l) => l.event === 'reminders.sent' && l.workItem === 'LED-1' && l.number === 1));
    assert.ok(lines.some((l) => l.event === 'reminders.run' && l.sent === 2));
  });

  test('running again the same day (or twice by accident) sends nothing more', async () => {
    const { job, fakeJira, at } = await setup();
    await job.run();
    at(26);
    assert.deepEqual(await job.run(), { waiting: 2, sent: 0, notDue: 2, failed: 0, deferred: 0 });
    assert.equal(fakeJira.byId('10002').comments.length, 1);
  });

  test('three days: three reminders, the last one says so, then silence', async () => {
    const { job, fakeJira, at } = await setup();
    for (const hours of [25, 49, 73, 97, 121]) {
      at(hours);
      await job.run();
    }
    const comments = fakeJira.byId('10002').comments.map((c) => JSON.stringify(c));
    assert.equal(comments.length, 3);
    assert.match(comments[2], /Reminder 3 of 3/);
    assert.match(comments[2], /waiting 3 days/);
    assert.match(comments[2], /This is the last automatic reminder for these changes\./);
  });

  test('an acknowledgement stops the reminders for that team', async () => {
    const { job, stores, fakeJira, at } = await setup();
    await job.run();
    const record = await stores.getRecord(REPOSITORY_UUID, 2);
    await stores.saveRecord(acknowledge(record, 'ledger', LEDGER_OWNER, hoursLater(30)).record);
    at(49);
    await job.run();
    assert.equal(fakeJira.byId('10003').comments.length, 1);
    assert.equal(fakeJira.byId('10002').comments.length, 2);
  });

  test('the job never rewrites the PR record; its counts live under their own key', async () => {
    const { job, stores, kv } = await setup();
    const before = JSON.stringify(await stores.getRecord(REPOSITORY_UUID, 2));
    await job.run();
    assert.equal(JSON.stringify(await stores.getRecord(REPOSITORY_UUID, 2)), before);
    const state = await stores.getReminder(REPOSITORY_UUID, 2, 'ledger');
    assert.equal(state.sent, 1);
    assert.equal(state.lastAt, hoursLater(25).toISOString());
    assert.ok(kv.data.has(reminderKey(REPOSITORY_UUID, 2, 'ledger')));
    assert.equal(reminderKey(REPOSITORY_UUID, 2, 'ledger'), 'reminder:e6c572ff-d533-4e21-a645-1d582cccff70:2:ledger');
  });

  test('a failed comment is logged, not counted, and tried again next run', async () => {
    let failing = true;
    const { job, stores, lines, at } = await setup({ fail: (call) => (failing && call.path.includes('/10003/comment') ? 500 : null) });
    const first = await job.run();
    assert.equal(first.sent, 1);
    assert.equal(first.failed, 1);
    assert.ok(lines.some((l) => l.event === 'reminders.failed' && l.workItem === 'LED-1'));
    assert.equal(await stores.getReminder(REPOSITORY_UUID, 2, 'ledger'), null);

    failing = false;
    at(26);
    assert.equal((await job.run()).sent, 1, 'Ledger is reminded on the next run');
  });

  test('damaged reminder data counts as no reminder yet', async () => {
    const { job, kv } = await setup();
    kv.data.set(reminderKey(REPOSITORY_UUID, 2, 'ledger'), { sent: 'lots' });
    assert.equal((await job.run()).sent, 2);
  });

  test('a run sends at most maxPerRun reminders; the rest wait for the next run', async () => {
    const { job } = await setup({ rules: { ...REMINDER_RULES, maxPerRun: 1 } });
    assert.deepEqual(await job.run(), { waiting: 2, sent: 1, notDue: 0, failed: 0, deferred: 1 });
  });
});
