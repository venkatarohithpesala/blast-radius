/**
 * Tests for step 3d: the Blast Radius panel on work items (view + Acknowledge),
 * and the web trigger saving the work item to PR links the panel relies on.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { createPanelActions } from '../src/panel/panel-actions.js';
import { createStores, REGISTRY_KEY } from '../src/storage/stores.js';
import { applyIssueKeys } from '../src/domain/pr-record.js';
import { buildVerdict } from '../src/domain/verdict.js';
import { createJiraApi } from '../src/jira/jira-api.js';
import { createWorkItemSync } from '../src/work-items/sync-work-items.js';
import { createIngestHandler } from '../src/webtrigger/handle-ingest.js';
import { sign } from '../src/webtrigger/signature.js';
import { createMemoryKv } from './helpers/memory-kv.js';
import { SAMPLE_REPOSITORY_UUID } from '../src/demo/sample-data.js';
import { createFakeJira } from './helpers/fake-jira.js';
import { demoRecord, demoRegistry, demoPayload, REPOSITORY_UUID, CHECKOUT_OWNER, LEDGER_OWNER } from './helpers/demo.js';

const NOW = new Date('2026-12-05T12:00:00Z');
const STRANGER = '712020:someone-else';
const IDS = { provider: '20001', checkout: '20002', ledger: '20003' };

/** Storage holding the demo PR record with its three work items, plus their links. */
async function setup({ jira = null } = {}) {
  const kv = createMemoryKv();
  const stores = createStores(kv);
  const record = applyIssueKeys(demoRecord(), [
    { consumerId: null, issueKey: 'PAY-1', issueId: IDS.provider },
    { consumerId: 'checkout', issueKey: 'CHK-1', issueId: IDS.checkout },
    { consumerId: 'ledger', issueKey: 'LED-1', issueId: IDS.ledger },
  ], NOW);
  await stores.saveRecord(record);
  for (const [consumerId, issueId] of [[null, IDS.provider], ['checkout', IDS.checkout], ['ledger', IDS.ledger]]) {
    await stores.saveIssueLink(issueId, { repository: record.repository, pullRequestId: record.pullRequestId, consumerId });
  }
  const lines = [];
  const logger = { info: (event, f) => lines.push({ event, ...f }), warn: (event, f) => lines.push({ event, ...f }) };
  const actions = createPanelActions({ stores, now: () => NOW, jira, logger });
  return { actions, stores, kv, lines };
}

describe('panel view', () => {
  test('migration work item: what breaks for this team, and the owner may acknowledge', async () => {
    const { actions } = await setup();
    const view = await actions.load(IDS.checkout, CHECKOUT_OWNER);

    assert.equal(view.role, 'migration');
    assert.equal(view.apiName, 'Payments API');
    assert.equal(view.pullRequest.url, 'https://bitbucket.org/vr-codegeist/payments-api/pull-requests/2');
    assert.equal(view.pullRequest.sample, false);
    assert.equal(view.team.name, 'Checkout');
    assert.equal(view.team.status, 'waiting');
    assert.deepEqual(view.team.changes.map((c) => c.operation), ['POST /refunds', 'POST /refunds']);
    assert.equal(view.canAcknowledge, true);
    assert.deepEqual(view.teams, [], 'team panels do not list other teams');
  });

  test('a Try it sample pull request is marked as a sample and has no link', async () => {
    const kv = createMemoryKv();
    const stores = createStores(kv);
    const record = applyIssueKeys({ ...demoRecord(), repository: SAMPLE_REPOSITORY_UUID }, [
      { consumerId: 'checkout', issueKey: 'CHK-1', issueId: IDS.checkout },
    ], NOW);
    await stores.saveRecord(record);
    await stores.saveIssueLink(IDS.checkout, { repository: record.repository, pullRequestId: record.pullRequestId, consumerId: 'checkout' });
    const logger = { info: () => {}, warn: () => {} };
    const view = await createPanelActions({ stores, now: () => NOW, jira: null, logger }).load(IDS.checkout, CHECKOUT_OWNER);

    assert.equal(view.pullRequest.sample, true);
    assert.equal(view.pullRequest.url, null);
  });

  test('anyone else sees the status but cannot acknowledge', async () => {
    const { actions } = await setup();
    const view = await actions.load(IDS.checkout, STRANGER);
    assert.equal(view.canAcknowledge, false);
    assert.equal(view.team.owner, CHECKOUT_OWNER);
  });

  test('provider work item: every team and the merge check message', async () => {
    const { actions } = await setup();
    const view = await actions.load(IDS.provider, STRANGER);
    assert.equal(view.role, 'provider');
    assert.equal(view.team, null);
    assert.equal(view.canAcknowledge, false);
    assert.deepEqual(view.teams.map((t) => `${t.name}:${t.issueKey}:${t.status}`), ['Checkout:CHK-1:waiting', 'Ledger:LED-1:waiting']);
    // No "Details in PAY-1." on PAY-1 itself: the person is already there.
    assert.equal(view.verdictMessage, 'Waiting for acknowledgement from Checkout (CHK-1), Ledger (LED-1).');
    assert.equal(view.passing, false);
  });

  test('a work item Blast Radius does not know shows nothing', async () => {
    const { actions } = await setup();
    assert.equal(await actions.load('99999', CHECKOUT_OWNER), null);
    assert.equal(await actions.status('99999'), null);
  });
});

describe('Acknowledge', () => {
  test('the owner acknowledges: saved, visible, and the PR passes once both teams have', async () => {
    const { actions, stores, lines } = await setup();

    const first = await actions.acknowledge(IDS.checkout, CHECKOUT_OWNER);
    assert.equal(first.ok, true);
    assert.equal(first.acknowledgedNow, true);
    assert.equal(first.view.team.status, 'acknowledged');
    assert.deepEqual(first.view.team.acknowledgement, { accountId: CHECKOUT_OWNER, at: NOW.toISOString() });
    assert.equal(first.view.canAcknowledge, false);
    assert.ok(lines.some((line) => line.event === 'panel.acknowledged' && line.accountId === CHECKOUT_OWNER));

    let record = await stores.getRecord(REPOSITORY_UUID, 2);
    assert.equal(buildVerdict(record).verdict, 'blocked', 'Ledger still pending');

    await actions.acknowledge(IDS.ledger, LEDGER_OWNER);
    record = await stores.getRecord(REPOSITORY_UUID, 2);
    assert.equal(buildVerdict(record).verdict, 'passed');
    assert.equal((await actions.load(IDS.provider, STRANGER)).passing, true);
  });

  test('only the registered owner can acknowledge; nothing is saved otherwise', async () => {
    const { actions, stores } = await setup();
    const result = await actions.acknowledge(IDS.checkout, STRANGER);
    assert.equal(result.ok, false);
    assert.match(result.error, /Only the team owner/);
    const record = await stores.getRecord(REPOSITORY_UUID, 2);
    assert.equal(record.teams.find((t) => t.consumerId === 'checkout').acknowledgement, null);
  });

  test('the owner of one team cannot acknowledge for another team', async () => {
    const { actions } = await setup();
    const result = await actions.acknowledge(IDS.ledger, CHECKOUT_OWNER);
    assert.equal(result.ok, false);
  });

  test('clicking twice is harmless', async () => {
    const { actions, stores } = await setup();
    await actions.acknowledge(IDS.checkout, CHECKOUT_OWNER);
    const historyBefore = (await stores.getRecord(REPOSITORY_UUID, 2)).history.length;
    const again = await actions.acknowledge(IDS.checkout, CHECKOUT_OWNER);
    assert.equal(again.ok, true);
    assert.equal(again.acknowledgedNow, false);
    assert.equal((await stores.getRecord(REPOSITORY_UUID, 2)).history.length, historyBefore);
  });

  test('the provider work item cannot be acknowledged', async () => {
    const { actions } = await setup();
    const result = await actions.acknowledge(IDS.provider, CHECKOUT_OWNER);
    assert.equal(result.ok, false);
    assert.match(result.error, /migration work item/);
  });

  test('a team no longer affected cannot acknowledge', async () => {
    const { actions, stores } = await setup();
    const record = await stores.getRecord(REPOSITORY_UUID, 2);
    await stores.saveRecord({ ...record, teams: record.teams.map((t) => (t.consumerId === 'checkout' ? { ...t, active: false } : t)) });
    const result = await actions.acknowledge(IDS.checkout, CHECKOUT_OWNER);
    assert.equal(result.ok, false);
    assert.match(result.error, /no longer affected/);
    assert.equal((await actions.load(IDS.checkout, CHECKOUT_OWNER)).team.status, 'not_affected');
  });

  test('adds a comment mentioning who acknowledged; a failed comment does not undo the acknowledgement', async () => {
    const fake = createFakeJira({ existing: [{ key: 'CHK-1', project: 'CHK' }] }); // gets id 10001
    const commenting = await setup({ jira: createJiraApi(fake.request) });
    // Point the Checkout link at the fake's id for this test.
    const record = await commenting.stores.getRecord(REPOSITORY_UUID, 2);
    await commenting.stores.saveIssueLink('10001', { repository: record.repository, pullRequestId: 2, consumerId: 'checkout' });

    await commenting.actions.acknowledge('10001', CHECKOUT_OWNER);
    const comment = fake.issues.get('CHK-1').comments[0];
    const mention = comment.content[0].content.find((node) => node.type === 'mention');
    assert.equal(mention.attrs.id, CHECKOUT_OWNER);

    const broken = await setup({ jira: { addComment: async () => { throw new Error('Jira down'); } } });
    const result = await broken.actions.acknowledge(IDS.ledger, LEDGER_OWNER);
    assert.equal(result.ok, true);
    assert.ok(broken.lines.some((line) => line.event === 'panel.comment_failed'));
  });
});

describe('collapsed panel status', () => {
  test('shows what needs doing at a glance', async () => {
    const { actions } = await setup();
    assert.deepEqual(await actions.status(IDS.checkout), { label: 'Needs acknowledgement', type: 'moved' });
    assert.deepEqual(await actions.status(IDS.provider), { label: '0/2 acknowledged', type: 'moved' });

    await actions.acknowledge(IDS.checkout, CHECKOUT_OWNER);
    assert.deepEqual(await actions.status(IDS.checkout), { label: 'Acknowledged', type: 'success' });
    assert.deepEqual(await actions.status(IDS.provider), { label: '1/2 acknowledged', type: 'moved' });

    await actions.acknowledge(IDS.ledger, LEDGER_OWNER);
    assert.deepEqual(await actions.status(IDS.provider), { label: 'All acknowledged', type: 'success' });
  });
});

describe('web trigger saves work item links for the panel', () => {
  test('after a check, each work item id leads to its PR record and team', async () => {
    const kv = createMemoryKv({ [REGISTRY_KEY]: demoRegistry() });
    const stores = createStores(kv);
    const fake = createFakeJira();
    const silent = { info() {}, warn() {}, error() {} };
    const handler = createIngestHandler({
      secret: 's', stores, now: () => NOW, logger: silent,
      syncWorkItems: createWorkItemSync({ jira: createJiraApi(fake.request), logger: silent }),
    });
    const body = JSON.stringify(demoPayload());
    const timestamp = String(Math.floor(NOW.getTime() / 1000));
    await handler({ body, headers: { 'x-blast-timestamp': [timestamp], 'x-blast-signature': [sign(body, timestamp, 's')] } });

    assert.deepEqual(await stores.getIssueLink(fake.issues.get('PAY-1').id), { repository: REPOSITORY_UUID, pullRequestId: 2, consumerId: null });
    assert.deepEqual(await stores.getIssueLink(fake.issues.get('LED-1').id), { repository: REPOSITORY_UUID, pullRequestId: 2, consumerId: 'ledger' });

    // And the panel then works on the real ids.
    const view = await createPanelActions({ stores, now: () => NOW }).load(fake.issues.get('CHK-1').id, CHECKOUT_OWNER);
    assert.equal(view.team.issueKey, 'CHK-1');
    assert.equal(view.canAcknowledge, true);
  });

  test('ignores malformed ids and rejects damaged links', async () => {
    const stores = createStores(createMemoryKv({ 'issue:5': { nonsense: true } }));
    assert.equal(await stores.getIssueLink('../x'), null);
    await assert.rejects(stores.getIssueLink('5'), /invalid/);
    await assert.rejects(stores.saveIssueLink('abc', { repository: 'r', pullRequestId: 1, consumerId: null }), /Invalid/);
  });
});
