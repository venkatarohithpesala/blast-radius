/**
 * Tests for the dashboard data (Jira, then Apps, then Blast Radius): tiles, the pull
 * request list, who is waiting, the dependency map and the activity feed.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { buildDashboard, DASHBOARD_LIMITS } from '../src/dashboard/build-dashboard.js';
import { createDashboardActions } from '../src/dashboard/dashboard-actions.js';
import { createStores, REGISTRY_KEY, reminderKey } from '../src/storage/stores.js';
import { applyIssueKeys, acknowledge, markClosed } from '../src/domain/pr-record.js';
import { createMemoryKv } from './helpers/memory-kv.js';
import { demoRegistry, demoRecord, DEMO_CHANGES, REPOSITORY_UUID, CHECKOUT_OWNER, LEDGER_OWNER } from './helpers/demo.js';

const CHECKED = new Date('2026-12-05T10:00:00Z');
const daysLater = (days) => new Date(CHECKED.getTime() + days * 24 * 60 * 60 * 1000);

/** Demo PR #2 (Checkout + Ledger waiting) with its work items. */
function pr2() {
  return applyIssueKeys(demoRecord({}, CHECKED), [
    { consumerId: null, issueKey: 'PAY-1', issueId: '1' },
    { consumerId: 'checkout', issueKey: 'CHK-1', issueId: '2' },
    { consumerId: 'ledger', issueKey: 'LED-1', issueId: '3' },
  ], CHECKED);
}

/** A second PR (#3) that only Ledger is affected by. */
function pr3(at = daysLater(1)) {
  const ledgerOnly = DEMO_CHANGES.filter((c) => c.path === '/refunds/{refundId}');
  return applyIssueKeys(
    demoRecord({ pullRequestId: 3, pullRequestTitle: 'Tidy refunds', breakingChanges: ledgerOnly, totalBreakingChanges: 1 }, at),
    [{ consumerId: 'ledger', issueKey: 'LED-2', issueId: '4' }],
    at,
  );
}

const build = (records, now = daysLater(2), extra = {}) =>
  buildDashboard({ registry: demoRegistry(), records, now, ...extra });

describe('tiles', () => {
  test('counts blocked PRs, waiting acknowledgements, changes caught, teams and APIs', () => {
    const { totals } = build([pr3(), pr2()]);
    assert.deepEqual(totals, { blockedPullRequests: 2, waitingAcknowledgements: 3, breakingChangesCaught: 5, mergedBeforeAcknowledgement: 0, teams: 2, apis: 1 });
  });

  test('breaking changes caught only counts the last 30 days', () => {
    assert.equal(build([pr2()], daysLater(29)).totals.breakingChangesCaught, 4);
    assert.equal(build([pr2()], daysLater(31)).totals.breakingChangesCaught, 0);
  });

  test('an empty site shows zeros, not errors', () => {
    const empty = buildDashboard({ registry: { apis: [], consumers: [] }, records: [], now: CHECKED });
    assert.deepEqual(empty.totals, { blockedPullRequests: 0, waitingAcknowledgements: 0, breakingChangesCaught: 0, mergedBeforeAcknowledgement: 0, teams: 0, apis: 0 });
    assert.deepEqual([empty.pullRequests, empty.waiting, empty.apis, empty.activity], [[], [], [], []]);
  });
});

describe('pull requests', () => {
  test('each PR with its teams, blocked ones first', () => {
    let ready = pr3();
    ready = acknowledge(ready, 'ledger', LEDGER_OWNER, daysLater(1.5), 'rovo').record;
    const { pullRequests } = build([ready, pr2()]);

    assert.deepEqual(pullRequests.map((p) => `#${p.id}:${p.status}`), ['#2:blocked', '#3:ready']);
    const [two, three] = pullRequests;
    assert.equal(two.url, 'https://bitbucket.org/vr-codegeist/payments-api/pull-requests/2');
    assert.equal(two.apiName, 'Payments API');
    assert.equal(two.breakingChanges, 4);
    assert.equal(two.providerWorkItem, 'PAY-1');
    assert.deepEqual(two.teams, [
      { team: 'Checkout', workItem: 'CHK-1', acknowledged: false, via: null },
      { team: 'Ledger', workItem: 'LED-1', acknowledged: false, via: null },
    ]);
    assert.deepEqual(three.teams, [{ team: 'Ledger', workItem: 'LED-2', acknowledged: true, via: 'rovo' }]);
  });

  test('acknowledgements from before 8 Dec (no "via") count as made in the panel', () => {
    let record = acknowledge(pr3(), 'ledger', LEDGER_OWNER, daysLater(1.5)).record;
    record = { ...record, teams: record.teams.map((t) => ({ ...t, acknowledgement: { ...t.acknowledgement, via: undefined } })) };
    assert.equal(build([record]).pullRequests[0].teams[0].via, 'panel');
  });

  test('breaking changes no registered team uses: no impact', () => {
    const unused = demoRecord({
      pullRequestId: 4,
      breakingChanges: [{ method: 'DELETE', path: '/webhooks/{id}', kind: 'operation_removed', detail: 'Operation removed', contractFile: 'openapi.yaml' }],
      totalBreakingChanges: 1,
    }, daysLater(1));
    assert.equal(build([unused]).pullRequests[0].status, 'no_impact');
    assert.equal(build([unused]).totals.blockedPullRequests, 0);
  });

  test('a PR quiet for 14 days is inactive: listed last, not blocking, nobody waiting', () => {
    const dashboard = build([pr3(daysLater(10)), pr2()], daysLater(14));
    assert.deepEqual(dashboard.pullRequests.map((p) => `#${p.id}:${p.status}`), ['#3:blocked', '#2:inactive']);
    assert.equal(dashboard.totals.blockedPullRequests, 1);
    assert.deepEqual(dashboard.waiting.map((w) => w.workItem), ['LED-2']);
  });

  test('the list is capped', () => {
    const many = Array.from({ length: DASHBOARD_LIMITS.pullRequests + 5 }, (_, i) => ({ ...pr2(), pullRequestId: i + 1 }));
    const dashboard = build(many);
    assert.equal(dashboard.pullRequests.length, DASHBOARD_LIMITS.pullRequests);
    assert.equal(dashboard.truncated.pullRequests, true);
  });
});

describe('waiting on teams', () => {
  test('longest wait first, with owner, days waiting and reminders sent', () => {
    const record2 = pr2();
    const reminders = new Map([
      [reminderKey(REPOSITORY_UUID, 2, 'ledger'), { fingerprint: record2.teams[1].fingerprint, sent: 2, lastAt: daysLater(2).toISOString() }],
      // Reminders about older changes don't count.
      [reminderKey(REPOSITORY_UUID, 2, 'checkout'), { fingerprint: 'older', sent: 3, lastAt: daysLater(1).toISOString() }],
    ]);
    const { waiting } = build([pr3(), record2], daysLater(3.5), { reminders });

    assert.deepEqual(waiting.map((w) => `${w.team}:${w.workItem}:${w.waitingDays}d:${w.remindersSent}/${w.remindersMax}`), [
      'Checkout:CHK-1:3d:0/3',
      'Ledger:LED-1:3d:2/3',
      'Ledger:LED-2:2d:0/3',
    ]);
    assert.equal(waiting[0].owner, CHECKOUT_OWNER);
    assert.equal(waiting[0].waitingSince, CHECKED.toISOString());
    assert.equal(waiting[0].breakingChanges, 2);
    assert.equal(waiting[2].pullRequest.title, 'Tidy refunds');
  });

  test('a team that acknowledged is not waiting', () => {
    const record = acknowledge(pr2(), 'checkout', CHECKOUT_OWNER, daysLater(1)).record;
    assert.deepEqual(build([record]).waiting.map((w) => w.team), ['Ledger']);
  });
});

describe('dependency map', () => {
  test('every operation with the teams that use it; operations an active PR breaks are marked', () => {
    const [api] = build([pr3(), pr2()]).apis;
    assert.equal(api.name, 'Payments API');
    assert.deepEqual(api.teams, ['Checkout', 'Ledger']);
    const byOperation = Object.fromEntries(api.operations.map((o) => [o.operation, o]));
    assert.deepEqual(byOperation['POST /refunds'], { operation: 'POST /refunds', teams: ['Checkout'], openPullRequests: [{ id: 2, waiting: true }] });
    assert.deepEqual(byOperation['GET /refunds/{refundId}'].openPullRequests, [{ id: 2, waiting: true }, { id: 3, waiting: true }]);
    assert.deepEqual(byOperation['POST /payments'].openPullRequests, []);
  });

  test('an operation stays marked after its teams acknowledged, but no longer as waiting', () => {
    const record = acknowledge(pr2(), 'checkout', CHECKOUT_OWNER, daysLater(1)).record;
    const [api] = build([record]).apis;
    const byOperation = Object.fromEntries(api.operations.map((o) => [o.operation, o.openPullRequests]));
    assert.deepEqual(byOperation['POST /refunds'], [{ id: 2, waiting: false }], 'Checkout acknowledged');
    assert.deepEqual(byOperation['GET /refunds/{refundId}'], [{ id: 2, waiting: true }], 'Ledger has not');
  });

  test('most-used operations first; path parameter names do not split an operation', () => {
    const registry = demoRegistry();
    registry.consumers[1].uses[0].operations.push('GET /payments/{id}');
    const [api] = buildDashboard({ registry, records: [], now: CHECKED }).apis;
    assert.deepEqual(api.operations[0], { operation: 'GET /payments/{paymentId}', teams: ['Checkout', 'Ledger'], openPullRequests: [] });
  });

  test('inactive PRs do not mark operations', () => {
    const [api] = build([pr2()], daysLater(20)).apis;
    assert.ok(api.operations.every((o) => o.openPullRequests.length === 0));
  });
});

describe('activity', () => {
  test('newest first, across PRs, including the last reminder sent', () => {
    let record2 = pr2();
    record2 = acknowledge(record2, 'checkout', CHECKOUT_OWNER, daysLater(1.2), 'rovo').record;
    const reminders = new Map([
      [reminderKey(REPOSITORY_UUID, 2, 'ledger'), { fingerprint: record2.teams[1].fingerprint, sent: 1, lastAt: daysLater(1.1).toISOString() }],
    ]);
    const { activity } = build([pr3(daysLater(1.5)), record2], daysLater(2), { reminders });

    assert.equal(activity[0].pullRequest.id, 3);
    const two = activity.filter((a) => a.pullRequest.id === 2).map((a) => a.event);
    assert.deepEqual(two.slice(0, 2), ['acknowledged', 'reminder_sent']);
    assert.ok(activity.some((a) => a.detail === 'Checkout acknowledged in Rovo'));
    assert.ok(activity.some((a) => a.detail === 'Reminder 1 of 3 sent to Ledger on LED-1'));
    assert.equal(new Set(activity.map((a) => a.key)).size, activity.length, 'row keys are unique');
  });

  test('identical checks in a row (Reruns) are shown once, with a count', () => {
    let record = pr2();
    const check = (at) => ({ at: at.toISOString(), event: 'pr_checked', detail: 'Commit abc1234: 4 breaking changes, 2 teams affected' });
    record = {
      ...record,
      history: [...record.history, check(daysLater(1)), check(daysLater(1.1)), check(daysLater(1.2)),
        { at: daysLater(1.3).toISOString(), event: 'acknowledged', detail: 'Ledger acknowledged' }, check(daysLater(1.4))],
    };
    const checks = build([record]).activity.filter((a) => a.detail.startsWith('Commit abc1234'));
    assert.deepEqual(checks.map((a) => [a.detail, a.at]), [
      ['Commit abc1234: 4 breaking changes, 2 teams affected', daysLater(1.4).toISOString()],
      ['Commit abc1234: 4 breaking changes, 2 teams affected (checked 3 times)', daysLater(1.2).toISOString()],
    ]);
  });

  test('the feed is capped', () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ ...pr2(), pullRequestId: i + 1 }));
    const dashboard = build(many);
    assert.equal(dashboard.activity.length, DASHBOARD_LIMITS.activity);
    assert.equal(dashboard.truncated.activity, true);
  });
});

describe('loading from storage', () => {
  test('reads the registry, records and reminder counts', async () => {
    const kv = createMemoryKv({ [REGISTRY_KEY]: demoRegistry() });
    const stores = createStores(kv);
    const record = pr2();
    await stores.saveRecord(record);
    await stores.saveReminder(REPOSITORY_UUID, 2, 'ledger', { fingerprint: record.teams[1].fingerprint, sent: 1, lastAt: daysLater(1).toISOString() });
    kv.data.set(reminderKey(REPOSITORY_UUID, 2, 'checkout'), { broken: true });

    const reminders = await stores.listReminders();
    assert.deepEqual([...reminders.keys()], [reminderKey(REPOSITORY_UUID, 2, 'ledger')], 'damaged entries are skipped');

    const dashboard = await createDashboardActions({ stores, now: () => daysLater(2) }).load();
    assert.equal(dashboard.totals.blockedPullRequests, 1);
    assert.deepEqual(dashboard.waiting.map((w) => w.remindersSent), [0, 1]);
    assert.equal(dashboard.generatedAt, daysLater(2).toISOString());
  });
});

describe('merged and declined pull requests', () => {
  test('merged before a team acknowledged: listed as merged, counted, and nobody is waiting any more', () => {
    const merged = markClosed(acknowledge(pr2(), 'checkout', CHECKOUT_OWNER, daysLater(1)).record, 'merged', daysLater(1.5), daysLater(1.5)).record;
    const dashboard = build([pr3(), merged]);

    assert.deepEqual(dashboard.pullRequests.map((p) => `#${p.id}:${p.status}`), ['#3:blocked', '#2:merged']);
    const row = dashboard.pullRequests[1];
    assert.deepEqual(row.mergedBeforeAcknowledgement, ['Ledger']);
    assert.equal(row.closedAt, daysLater(1.5).toISOString());
    assert.equal(dashboard.totals.blockedPullRequests, 1);
    assert.equal(dashboard.totals.mergedBeforeAcknowledgement, 1);
    assert.deepEqual(dashboard.waiting.map((w) => w.workItem), ['LED-2'], 'PR #2 is closed: nobody waits for it');
    const [api] = dashboard.apis;
    assert.deepEqual(api.operations.find((o) => o.operation === 'POST /refunds').openPullRequests, [], 'closed PRs are not "open"');
    assert.ok(dashboard.activity.some((a) => a.event === 'pr_merged' && a.detail === 'Pull request merged before Ledger acknowledged'));
  });

  test('declined: listed as declined, never counted as merged early', () => {
    const declined = markClosed(pr2(), 'declined', daysLater(1), daysLater(1)).record;
    const dashboard = build([declined]);
    assert.equal(dashboard.pullRequests[0].status, 'declined');
    assert.deepEqual(dashboard.pullRequests[0].mergedBeforeAcknowledgement, []);
    assert.equal(dashboard.totals.mergedBeforeAcknowledgement, 0);
    assert.equal(dashboard.totals.waitingAcknowledgements, 0);
  });
});
