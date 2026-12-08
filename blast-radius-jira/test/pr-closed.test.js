/**
 * Tests for merged / declined pull requests: the Bitbucket app sends a signed
 * "pull_request_closed" message to the same web trigger; Blast Radius marks the
 * record closed, warns teams when a PR was merged before they acknowledged,
 * and stops counting, reminding and listing the PR as open.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { createIngestHandler } from '../src/webtrigger/handle-ingest.js';
import { sign } from '../src/webtrigger/signature.js';
import { createStores, REGISTRY_KEY } from '../src/storage/stores.js';
import { acknowledge, markClosed, isOpen, reconcileRecord } from '../src/domain/pr-record.js';
import { validateClosedPayload, validatePayload } from '../src/domain/payload.js';
import { findAffectedTeams } from '../src/domain/impact.js';
import { findWaitingTeams } from '../src/reminders/reminders.js';
import { pendingAcknowledgements, impactOfChange, draftMigrationNote } from '../src/rovo/queries.js';
import { createJiraApi } from '../src/jira/jira-api.js';
import { createWorkItemSync } from '../src/work-items/sync-work-items.js';
import { createMemoryKv } from './helpers/memory-kv.js';
import { createFakeJira } from './helpers/fake-jira.js';
import { demoRegistry, demoPayload, demoRecord, REPOSITORY_UUID, CHECKOUT_OWNER, LEDGER_OWNER } from './helpers/demo.js';

const SECRET = 'test-secret';
const NOW = new Date('2026-12-09T10:00:00Z');
const NOW_SECONDS = Math.floor(NOW.getTime() / 1000);

/** The message the Bitbucket app sends when PR #2 is merged / declined. */
const closedMessage = (overrides = {}) => ({
  schemaVersion: 1,
  type: 'pull_request_closed',
  workspace: '{7bff2d2a-4f70-4b0f-b663-f034cef63341}',
  repository: REPOSITORY_UUID,
  pullRequestId: 2,
  state: 'merged',
  closedAt: '2026-12-09T09:58:00.000Z',
  ...overrides,
});

function signedEvent(payload, { secret = SECRET } = {}) {
  const body = JSON.stringify(payload);
  const timestamp = String(NOW_SECONDS);
  return { body, headers: { 'x-blast-timestamp': [timestamp], 'x-blast-signature': [sign(body, timestamp, secret)] } };
}

/** The web trigger with a fake Jira; PR #2 already checked (PAY-1, CHK-1, LED-1 created). */
async function setup() {
  const fake = createFakeJira();
  const jira = createJiraApi(fake.request);
  const lines = [];
  const logger = {
    info: (event, f) => lines.push({ event, ...f }),
    warn: (event, f) => lines.push({ event, ...f }),
    error: (event, f) => lines.push({ event, ...f }),
  };
  const kv = createMemoryKv({ [REGISTRY_KEY]: demoRegistry() });
  const stores = createStores(kv);
  const handler = createIngestHandler({
    secret: SECRET,
    stores,
    now: () => NOW,
    logger,
    syncWorkItems: createWorkItemSync({ jira, logger }),
    jira,
  });
  await handler(signedEvent(demoPayload()));
  const send = async (message) => {
    const response = await handler(signedEvent(message));
    return { status: response.statusCode, body: JSON.parse(response.body) };
  };
  const comments = (key) => fake.issues.get(key).comments.map((c) => JSON.stringify(c));
  return { send, stores, fake, lines, comments };
}

const record2 = (stores) => stores.getRecord(REPOSITORY_UUID, 2);

describe('the message', () => {
  test('a valid message', () => {
    const { payload } = validateClosedPayload(closedMessage());
    assert.equal(payload.state, 'merged');
    assert.equal(payload.closedAt.toISOString(), '2026-12-09T09:58:00.000Z');
  });

  test('anything else is rejected with reasons', () => {
    const { payload, errors } = validateClosedPayload(
      closedMessage({ state: 'MERGED', pullRequestId: 0, closedAt: 'yesterday', repository: 'payments-api' }),
    );
    assert.equal(payload, null);
    assert.equal(errors.length, 4);
    assert.equal(validateClosedPayload([]).payload, null);
  });
});

describe('merged', () => {
  test('before Ledger acknowledged: record closed, Ledger warned, provider told; Checkout left alone', async () => {
    const { send, stores, comments, lines } = await setup();
    const checked = await record2(stores);
    await stores.saveRecord(acknowledge(checked, 'checkout', CHECKOUT_OWNER, NOW).record);

    const { status, body } = await send(closedMessage());
    assert.equal(status, 200);
    assert.deepEqual(body, { ok: true, tracked: true });

    const saved = await record2(stores);
    assert.equal(saved.state, 'merged');
    assert.equal(saved.closedAt, '2026-12-09T09:58:00.000Z');
    assert.deepEqual(saved.closedWithoutAcknowledgement, ['Ledger']);
    assert.equal(saved.history.at(-1).detail, 'Pull request merged before Ledger acknowledged');

    const [warning] = comments('LED-1');
    assert.match(warning, /⚠️/);
    assert.ok(warning.includes(`"id":"${LEDGER_OWNER}"`), 'the owner is @mentioned');
    assert.match(warning, /was merged before Ledger acknowledged its breaking changes to the Payments API/);
    assert.deepEqual(comments('CHK-1'), [], 'Checkout had acknowledged');
    assert.match(comments('PAY-1')[0], /was merged before Ledger acknowledged/);
    assert.ok(lines.some((l) => l.event === 'closed.recorded' && l.state === 'merged'));
  });

  test('after everyone acknowledged: only the provider work item gets a note', async () => {
    const { send, stores, comments } = await setup();
    let record = await record2(stores);
    record = acknowledge(record, 'checkout', CHECKOUT_OWNER, NOW).record;
    record = acknowledge(record, 'ledger', LEDGER_OWNER, NOW).record;
    await stores.saveRecord(record);

    await send(closedMessage());
    assert.deepEqual([...comments('CHK-1'), ...comments('LED-1')], []);
    assert.match(comments('PAY-1')[0], /✅.*was merged\. Every affected team had acknowledged \(Checkout, Ledger\)/);
    assert.deepEqual((await record2(stores)).closedWithoutAcknowledgement, []);
  });

  test('the same event twice changes nothing and posts nothing more', async () => {
    const { send, stores, comments } = await setup();
    await send(closedMessage());
    const before = JSON.stringify(await record2(stores));
    const again = await send(closedMessage());
    assert.equal(again.status, 200);
    assert.equal(JSON.stringify(await record2(stores)), before);
    assert.equal(comments('LED-1').length, 1);
    assert.equal(comments('PAY-1').length, 1);
  });
});

describe('declined', () => {
  test('every affected team hears there is nothing to migrate', async () => {
    const { send, stores, comments } = await setup();
    await send(closedMessage({ state: 'declined' }));

    const saved = await record2(stores);
    assert.equal(saved.state, 'declined');
    assert.deepEqual(saved.closedWithoutAcknowledgement, []);
    for (const key of ['CHK-1', 'LED-1']) {
      assert.match(comments(key)[0], /was declined, so these breaking changes will not ship\. Nothing needs to be migrated/);
    }
    assert.match(comments('PAY-1')[0], /ℹ️.*was declined/);
  });
});

describe('safety', () => {
  test('a PR Blast Radius never tracked is fine: nothing to record', async () => {
    const { send, lines } = await setup();
    const { status, body } = await send(closedMessage({ pullRequestId: 99 }));
    assert.equal(status, 200);
    assert.deepEqual(body, { ok: true, tracked: false });
    assert.ok(lines.some((l) => l.event === 'closed.not_tracked'));
  });

  test('invalid messages are rejected and change nothing', async () => {
    const { send, stores } = await setup();
    assert.equal((await send(closedMessage({ state: 'merged-ish' }))).status, 400);
    assert.equal(isOpen(await record2(stores)), true);
  });

  test('an unsigned or wrongly signed message is refused', async () => {
    const { stores } = await setup();
    const handler = createIngestHandler({ secret: SECRET, stores, now: () => NOW, logger: { info() {}, warn() {}, error() {} } });
    const response = await handler(signedEvent(closedMessage(), { secret: 'wrong' }));
    assert.equal(response.statusCode, 401);
    assert.equal(isOpen(await record2(stores)), true);
  });

  test('a failed comment does not undo the closing', async () => {
    const { stores } = await setup();
    const failingJira = createJiraApi(createFakeJira({ fail: () => 500 }).request);
    const lines = [];
    const handler = createIngestHandler({
      secret: SECRET,
      stores,
      now: () => NOW,
      logger: { info() {}, warn: (event) => lines.push(event), error() {} },
      jira: failingJira,
    });
    const response = await handler(signedEvent(closedMessage()));
    assert.equal(response.statusCode, 200);
    assert.equal((await record2(stores)).state, 'merged');
    assert.ok(lines.includes('closed.comment_failed'));
  });
});

describe('a closed PR is no longer "open" anywhere', () => {
  const merged = () => markClosed(demoRecord({}, new Date('2026-12-05T10:00:00Z')), 'merged', NOW, NOW).record;

  test('a new check (e.g. a reopened PR) makes it open again', () => {
    const { payload } = validatePayload(demoPayload({ sourceCommit: 'cccccccccccc' }));
    const again = reconcileRecord(merged(), payload, findAffectedTeams(demoRegistry(), payload.repositoryName, payload.breakingChanges), NOW);
    assert.equal(again.state, 'open');
    assert.equal(again.closedAt, null);
  });

  test('no reminders', () => {
    assert.equal(findWaitingTeams([merged()], new Date('2026-12-10T12:00:00Z')).length, 0);
  });

  test('Rovo: not pending, not "already in progress", no migration note unless asked by number', () => {
    const registry = demoRegistry();
    const records = [merged()];
    assert.deepEqual(pendingAcknowledgements(registry, records, { team: 'Ledger', accountId: null }).items, []);
    assert.deepEqual(impactOfChange(registry, records, { operations: 'POST /refunds' }).openPullRequests, []);
    assert.match(draftMigrationNote(registry, records, { team: 'Ledger' }).error, /No pull request/);
    assert.equal(draftMigrationNote(registry, records, { team: 'Ledger', pullRequestId: 2 }).pullRequest.state, 'merged');
  });

  test('markClosed itself: merged twice is not a change; declined lists nobody as late', () => {
    const once = merged();
    assert.equal(markClosed(once, 'merged', NOW, NOW).changed, false);
    const declined = markClosed(demoRecord(), 'declined', NOW, NOW);
    assert.deepEqual(declined.unacknowledged, []);
    assert.equal(declined.record.history.at(-1).event, 'pr_declined');
  });
});

describe('the work item panel', () => {
  async function panelSetup(state, { acknowledged = false } = {}) {
    const { createPanelActions } = await import('../src/panel/panel-actions.js');
    const { applyIssueKeys } = await import('../src/domain/pr-record.js');
    const kv = createMemoryKv();
    const stores = createStores(kv);
    let record = applyIssueKeys(demoRecord(), [
      { consumerId: null, issueKey: 'PAY-1', issueId: '1' },
      { consumerId: 'ledger', issueKey: 'LED-1', issueId: '3' },
    ], NOW);
    if (acknowledged) record = acknowledge(record, 'ledger', LEDGER_OWNER, NOW).record;
    record = markClosed(record, state, NOW, NOW).record;
    await stores.saveRecord(record);
    await stores.saveIssueLink('1', { repository: record.repository, pullRequestId: 2, consumerId: null });
    await stores.saveIssueLink('3', { repository: record.repository, pullRequestId: 2, consumerId: 'ledger' });
    return createPanelActions({ stores, now: () => NOW });
  }

  test('merged before Ledger acknowledged: the owner is warned and can still acknowledge', async () => {
    const panel = await panelSetup('merged');
    const view = await panel.load('3', LEDGER_OWNER);
    assert.equal(view.pullRequest.state, 'merged');
    assert.deepEqual(view.pullRequest.mergedBeforeAcknowledgement, ['Checkout', 'Ledger']);
    assert.equal(view.canAcknowledge, true);
    assert.deepEqual(await panel.status('3'), { label: 'Merged before acknowledgement', type: 'removed' });
    assert.deepEqual(await panel.status('1'), { label: 'Merged early', type: 'removed' });
  });

  test('declined: nothing to acknowledge', async () => {
    const panel = await panelSetup('declined');
    assert.equal((await panel.load('3', LEDGER_OWNER)).canAcknowledge, false);
    assert.deepEqual(await panel.status('3'), { label: 'PR declined', type: 'default' });
  });

  test('merged after everyone acknowledged', async () => {
    const panel = await panelSetup('merged', { acknowledged: true });
    assert.deepEqual(await panel.status('3'), { label: 'Acknowledged', type: 'success' });
  });
});
