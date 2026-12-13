/**
 * Tests for the PR record (memory per PR), acknowledgements and the verdict.
 * Run with:  npm test
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import {
  reconcileRecord,
  acknowledge,
  withIssueKey,
  isAcknowledged,
  recordKey,
  fingerprintChanges,
  MAX_HISTORY,
} from '../src/domain/pr-record.js';
import { buildVerdict } from '../src/domain/verdict.js';
import { findAffectedTeams } from '../src/domain/impact.js';
import { validatePayload } from '../src/domain/payload.js';
import { findIssueKey } from '../src/domain/jira-keys.js';
import { demoRegistry, demoPayload, DEMO_CHANGES, REPOSITORY_UUID, CHECKOUT_OWNER, LEDGER_OWNER } from './helpers/demo.js';

const T1 = new Date('2026-12-04T10:00:00Z');
const T2 = new Date('2026-12-04T11:00:00Z');
const T3 = new Date('2026-12-04T12:00:00Z');

/**
 * Run one "PR checked" step: validate payload, then impact, then reconcile.
 * @param {object | null} existing
 * @param {object} payloadOverrides
 * @param {Date} now
 */
function check(existing, payloadOverrides, now) {
  const { payload } = validatePayload(demoPayload(payloadOverrides));
  assert.ok(payload);
  const impact = findAffectedTeams(demoRegistry(), payload.repositoryName, payload.breakingChanges);
  return reconcileRecord(existing, payload, impact, now);
}

/** Give both teams a work item, as step 3c will. */
function withIssues(record) {
  let next = withIssueKey(record, 'checkout', 'CHK-1', T1);
  next = withIssueKey(next, 'ledger', 'LED-1', T1);
  return withIssueKey(next, null, 'PAY-12', T1);
}

const team = (record, id) => record.teams.find((t) => t.consumerId === id);

describe('reconcileRecord', () => {
  test('first check creates the record with both teams waiting', () => {
    const record = check(null, {}, T1);

    assert.equal(record.pullRequestId, 2);
    assert.equal(record.providerProject, 'PAY');
    assert.equal(record.providerIssueKey, null);
    assert.equal(record.truncated, false);
    assert.deepEqual(record.teams.map((t) => [t.team, t.project, t.active, t.issueKey, t.acknowledgement]), [
      ['Checkout', 'CHK', true, null, null],
      ['Ledger', 'LED', true, null, null],
    ]);
    assert.deepEqual(record.history.map((h) => h.event), ['pr_checked', 'team_affected', 'team_affected']);
    assert.equal(record.createdAt, T1.toISOString());
  });

  test('a new push with the same changes keeps work items and acknowledgements', () => {
    let record = withIssues(check(null, {}, T1));
    record = acknowledge(record, 'checkout', CHECKOUT_OWNER, T1).record;

    const again = check(record, { sourceCommit: 'ffff0000aaaa' }, T2);

    assert.equal(team(again, 'checkout').issueKey, 'CHK-1');
    assert.ok(isAcknowledged(team(again, 'checkout')));
    assert.equal(again.providerIssueKey, 'PAY-12');
    assert.equal(again.createdAt, T1.toISOString());
    assert.equal(again.updatedAt, T2.toISOString());
  });

  test('a push that changes what a team is affected by resets only that team\'s acknowledgement', () => {
    let record = withIssues(check(null, {}, T1));
    record = acknowledge(record, 'checkout', CHECKOUT_OWNER, T1).record;
    record = acknowledge(record, 'ledger', LEDGER_OWNER, T1).record;

    // New push: an extra breaking change on an operation only Checkout uses.
    const extra = { method: 'POST', path: '/payments', kind: 'required_property_added', detail: 'Request body: field "region" was added and is required', contractFile: 'openapi.yaml' };
    const again = check(record, { breakingChanges: [...DEMO_CHANGES, extra], totalBreakingChanges: 5 }, T2);

    assert.equal(isAcknowledged(team(again, 'checkout')), false);
    assert.equal(isAcknowledged(team(again, 'ledger')), true);
    assert.ok(again.history.some((h) => h.event === 'acknowledgement_reset' && h.detail.startsWith('Checkout')));
  });

  test('a team no longer affected stays in the record but stops blocking', () => {
    const record = withIssues(check(null, {}, T1));
    const onlyCheckout = DEMO_CHANGES.filter((c) => c.path === '/refunds');
    const again = check(record, { breakingChanges: onlyCheckout, totalBreakingChanges: 2 }, T2);

    assert.equal(team(again, 'ledger').active, false);
    assert.equal(team(again, 'ledger').issueKey, 'LED-1', 'work item reference kept');
    assert.deepEqual(buildVerdict(again).affectedTeams, ['Checkout']);
    assert.ok(again.history.some((h) => h.event === 'team_no_longer_affected'));
  });

  test('a team that becomes affected again is reported again', () => {
    const first = check(null, {}, T1);
    const without = check(first, { breakingChanges: DEMO_CHANGES.filter((c) => c.path === '/refunds'), totalBreakingChanges: 2 }, T2);
    const back = check(without, {}, T3);
    assert.equal(team(back, 'ledger').active, true);
    assert.equal(back.history.filter((h) => h.event === 'team_affected' && h.detail.startsWith('Ledger')).length, 2);
  });

  test('history is capped', () => {
    let record = check(null, {}, T1);
    for (let i = 0; i < MAX_HISTORY + 10; i += 1) record = check(record, {}, T2);
    assert.equal(record.history.length, MAX_HISTORY);
  });

  test('more changes than were sent marks the record as truncated', () => {
    assert.equal(check(null, { totalBreakingChanges: 400 }, T1).truncated, true);
  });

  test('storage key has no braces', () => {
    assert.equal(recordKey(REPOSITORY_UUID, 2), 'pr:e6c572ff-d533-4e21-a645-1d582cccff70:2');
  });

  test('fingerprint ignores order but not content', () => {
    const a = fingerprintChanges([...DEMO_CHANGES]);
    assert.equal(fingerprintChanges([...DEMO_CHANGES].reverse()), a);
    assert.notEqual(fingerprintChanges(DEMO_CHANGES.slice(1)), a);
  });
});

describe('acknowledge', () => {
  test('only the registered owner can acknowledge, once', () => {
    const record = withIssues(check(null, {}, T1));

    assert.equal(acknowledge(record, 'checkout', LEDGER_OWNER, T2).error, 'not_owner');
    assert.equal(acknowledge(record, 'nobody', CHECKOUT_OWNER, T2).error, 'unknown_team');

    const { record: acked, error } = acknowledge(record, 'checkout', CHECKOUT_OWNER, T2);
    assert.equal(error, null);
    assert.deepEqual(team(acked, 'checkout').acknowledgement, {
      accountId: CHECKOUT_OWNER,
      at: T2.toISOString(),
      fingerprint: team(record, 'checkout').fingerprint,
      via: 'panel',
    });
    assert.equal(acked.history.at(-1).event, 'acknowledged');
    assert.equal(acked.history.at(-1).detail, 'Checkout acknowledged');
    assert.equal(acknowledge(acked, 'checkout', CHECKOUT_OWNER, T3).error, 'already_acknowledged');
  });

  test('a team that is no longer affected cannot acknowledge', () => {
    const record = check(check(null, {}, T1), { breakingChanges: DEMO_CHANGES.filter((c) => c.path === '/refunds'), totalBreakingChanges: 2 }, T2);
    assert.equal(acknowledge(record, 'ledger', LEDGER_OWNER, T3).error, 'not_active');
  });

  test('does not change the original record', () => {
    const record = check(null, {}, T1);
    const before = JSON.stringify(record);
    acknowledge(record, 'checkout', CHECKOUT_OWNER, T2);
    assert.equal(JSON.stringify(record), before);
  });
});

/** The decision part of a verdict (without the per-team details). */
const core = ({ verdict, message, affectedTeams }) => ({ verdict, message, affectedTeams });

describe('buildVerdict', () => {
  test('the full demo journey: blocked, then blocked, then passed', () => {
    let record = withIssues(check(null, {}, T1));
    assert.deepEqual(buildVerdict(record), {
      verdict: 'blocked',
      message: 'Waiting for acknowledgement from Checkout (CHK-1), Ledger (LED-1). Details in PAY-12.',
      affectedTeams: ['Checkout', 'Ledger'],
      // The details behind the Bitbucket PR report.
      teams: [
        { team: 'Checkout', project: 'CHK', workItem: 'CHK-1', acknowledged: false, operations: ['POST /refunds'] },
        {
          team: 'Ledger',
          project: 'LED',
          workItem: 'LED-1',
          acknowledged: false,
          operations: buildVerdict(record).teams[1].operations,
        },
      ],
      providerWorkItem: 'PAY-12',
    });
    assert.deepEqual([...buildVerdict(record).teams[1].operations].sort(), ['GET /payments/{paymentId}/refunds', 'GET /refunds/{refundId}']);

    record = acknowledge(record, 'checkout', CHECKOUT_OWNER, T2).record;
    assert.equal(buildVerdict(record).message, 'Waiting for acknowledgement from Ledger (LED-1). Details in PAY-12.');

    record = acknowledge(record, 'ledger', LEDGER_OWNER, T3).record;
    assert.deepEqual(core(buildVerdict(record)), {
      verdict: 'passed',
      message: 'All affected teams acknowledged: Checkout (CHK-1), Ledger (LED-1). Details in PAY-12.',
      affectedTeams: ['Checkout', 'Ledger'],
    });
    assert.deepEqual(buildVerdict(record).teams.map((t) => t.acknowledged), [true, true]);
  });

  test('before work items exist, teams are named without keys', () => {
    assert.equal(buildVerdict(check(null, {}, T1)).message, 'Waiting for acknowledgement from Checkout, Ledger.');
  });

  test('no affected team passes, and mentions unregistered contracts', () => {
    const record = check(null, { repositoryName: 'vr-codegeist/unknown-service' }, T1);
    assert.deepEqual(core(buildVerdict(record)), {
      verdict: 'passed',
      message: 'No registered team uses the changed operations. Not registered in Blast Radius: openapi.yaml. Register it so its consumers can be found.',
      affectedTeams: [],
    });
  });

  test('a truncated change set always blocks', () => {
    const verdict = buildVerdict(check(null, { totalBreakingChanges: 400 }, T1));
    assert.equal(verdict.verdict, 'blocked');
    assert.match(verdict.message, /400 breaking changes, too many to analyse safely/);
  });
});

describe('findIssueKey', () => {
  test('finds a key in the title or branch, title first', () => {
    assert.equal(findIssueKey(['PAY-12: Simplify refunds', 'PAY-99-other'], 'PAY'), 'PAY-12');
    assert.equal(findIssueKey(['Simplify refunds', 'feature/PAY-34-remove-reason'], 'PAY'), 'PAY-34');
  });

  test('only keys from the provider space count', () => {
    assert.equal(findIssueKey(['Fix CHK-5 and PAY-7'], 'PAY'), 'PAY-7');
    assert.equal(findIssueKey(['Fix CHK-5'], 'PAY'), null);
    assert.equal(findIssueKey(['Fix CHK-5'], null), 'CHK-5');
  });

  test('ignores look-alikes', () => {
    for (const text of ['utf-8', 'pay-12', 'XPAY-12 is not PAY', 'PAY-0', 'PAY-', 'v1.2-3']) {
      assert.equal(findIssueKey([text], 'PAY'), null, text);
    }
  });
});

describe('acknowledgements survive rewording, not real changes', () => {
  /** The demo changes as the Bitbucket app sends them since 8 Dec: with a stable subject. */
  const SUBJECTS = ['response:200|[].reason', 'request-body|currency', 'response:201|reason', 'response:200|reason'];
  const withSubjects = (changes = DEMO_CHANGES) => changes.map((change, i) => ({ ...change, subject: SUBJECTS[i] }));
  const reword = (changes) => changes.map((change) => ({ ...change, detail: `${change.detail} (reworded)` }));

  test('the same changes with better wording: still acknowledged', () => {
    let record = check(null, { breakingChanges: withSubjects() }, T1);
    record = acknowledge(record, 'ledger', LEDGER_OWNER, T2).record;
    record = check(record, { breakingChanges: reword(withSubjects()) }, T3);
    assert.equal(isAcknowledged(team(record, 'ledger')), true);
    assert.ok(!record.history.some((h) => h.event === 'acknowledgement_reset'));
  });

  test('a different field on the same operation: acknowledgement needed again', () => {
    let record = check(null, { breakingChanges: withSubjects() }, T1);
    record = acknowledge(record, 'ledger', LEDGER_OWNER, T2).record;
    const changed = withSubjects().map((c) => (c.subject === 'response:200|reason' ? { ...c, subject: 'response:200|amount' } : c));
    record = check(record, { breakingChanges: changed }, T3);
    assert.equal(isAcknowledged(team(record, 'ledger')), false);
    assert.equal(isAcknowledged(team(record, 'checkout')), false, 'Checkout never acknowledged');
    assert.ok(record.history.some((h) => h.event === 'acknowledgement_reset'));
  });

  test('upgrade: acknowledged before subjects existed, same changes arrive with subjects: kept once', () => {
    let record = check(null, {}, T1); // older Bitbucket app: no subjects
    record = acknowledge(record, 'checkout', CHECKOUT_OWNER, T2).record;
    record = check(record, { breakingChanges: reword(withSubjects()) }, T3);
    assert.equal(isAcknowledged(team(record, 'checkout')), true);
    assert.equal(team(record, 'checkout').acknowledgement.accountId, CHECKOUT_OWNER);
  });

  test('upgrade does not hide real differences: other operations or kinds still reset', () => {
    let record = check(null, {}, T1);
    record = acknowledge(record, 'checkout', CHECKOUT_OWNER, T2).record;
    // Checkout's response-field removal is gone; something else changed instead.
    const different = withSubjects().map((c) =>
      c.method === 'POST' && c.kind === 'response_property_removed' ? { ...c, kind: 'type_changed' } : c,
    );
    record = check(record, { breakingChanges: different }, T3);
    assert.equal(isAcknowledged(team(record, 'checkout')), false);
  });

  test('without subjects the fingerprint is exactly what it was before (no surprise resets on deploy)', () => {
    const legacy = DEMO_CHANGES.filter((c) => c.method === 'POST');
    assert.equal(fingerprintChanges(legacy), fingerprintChanges(legacy.map((c) => ({ ...c }))));
    assert.notEqual(fingerprintChanges(legacy), fingerprintChanges(reword(legacy)), 'old behaviour kept for old payloads');
    assert.equal(fingerprintChanges(withSubjects().slice(1, 3)), fingerprintChanges(reword(withSubjects()).slice(1, 3)));
  });

  test('the payload accepts a subject and checks it', () => {
    assert.equal(validatePayload(demoPayload({ breakingChanges: withSubjects() })).payload?.breakingChanges[0].subject, 'response:200|[].reason');
    const bad = validatePayload(demoPayload({ breakingChanges: [{ ...DEMO_CHANGES[0], subject: 42 }] }));
    assert.equal(bad.payload, null);
    assert.match(bad.errors.join(' '), /subject/);
  });
});

describe('how long a team has been waiting (for reminders)', () => {
  const T4 = new Date('2026-12-05T12:00:00Z');

  test('the wait starts when a team is first affected and carries on over pushes', () => {
    let record = check(null, {}, T1);
    assert.equal(team(record, 'checkout').pendingSince, T1.toISOString());
    record = check(record, { sourceCommit: 'ffff0000aaaa' }, T2);
    assert.equal(team(record, 'checkout').pendingSince, T1.toISOString());
  });

  test('a reset acknowledgement starts a new wait', () => {
    let record = check(null, {}, T1);
    record = acknowledge(record, 'checkout', CHECKOUT_OWNER, T2).record;
    record = check(record, { breakingChanges: DEMO_CHANGES.slice(0, 2), totalBreakingChanges: 2 }, T4);
    assert.equal(isAcknowledged(team(record, 'checkout')), false);
    assert.equal(team(record, 'checkout').pendingSince, T4.toISOString());
  });

  test('a team affected again starts a new wait', () => {
    const first = check(null, {}, T1);
    const without = check(first, { breakingChanges: DEMO_CHANGES.filter((c) => c.path === '/refunds'), totalBreakingChanges: 2 }, T2);
    const back = check(without, {}, T4);
    assert.equal(team(back, 'ledger').pendingSince, T4.toISOString());
  });

  test('records saved before pendingSince existed keep null until the team starts a new wait', () => {
    const old = check(null, {}, T1);
    const legacy = { ...old, teams: old.teams.map(({ pendingSince, ...rest }) => rest) };
    assert.equal(team(check(legacy, {}, T2), 'checkout').pendingSince, null);
  });

  test('an acknowledgement made in Rovo says so in the history', () => {
    const record = check(null, {}, T1);
    const { record: acked } = acknowledge(record, 'ledger', LEDGER_OWNER, T2, 'rovo');
    assert.equal(team(acked, 'ledger').acknowledgement.via, 'rovo');
    assert.equal(acked.history.at(-1).detail, 'Ledger acknowledged in Rovo');
  });
});
