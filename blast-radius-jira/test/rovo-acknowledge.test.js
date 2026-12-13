/**
 * Tests for the Rovo action "acknowledge-change": a team owner asks the
 * Blast Radius agent to acknowledge their migration work item.
 *
 * It must follow exactly the panel's rules (owner only, same comment), take
 * the user from the Forge context only, and explain every refusal.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { createRovoActions } from '../src/rovo/actions.js';
import { parseWorkItemKey, findWorkItem } from '../src/rovo/queries.js';
import { createPanelActions } from '../src/panel/panel-actions.js';
import { createStores, REGISTRY_KEY } from '../src/storage/stores.js';
import { applyIssueKeys } from '../src/domain/pr-record.js';
import { buildVerdict } from '../src/domain/verdict.js';
import { createJiraApi } from '../src/jira/jira-api.js';
import { createMemoryKv } from './helpers/memory-kv.js';
import { createFakeJira } from './helpers/fake-jira.js';
import { demoRegistry, demoRecord, REPOSITORY_UUID, CHECKOUT_OWNER, LEDGER_OWNER } from './helpers/demo.js';

const NOW = new Date('2026-12-08T09:00:00Z');
const STRANGER = '712020:someone-else';

/** The user, as Rovo puts it in the invocation context. */
const as = (accountId, inputs = {}) => [{ ...inputs, context: { accountId } }, {}];

/**
 * Storage with the demo PR #2 and its work items PAY-1, CHK-1, LED-1 (ids
 * 10001 to 10003 in the fake Jira), linked like the web trigger links them.
 * @param {{ withIds?: boolean }} [options]  false = a record saved before ids were stored.
 */
async function setup({ withIds = true } = {}) {
  const fakeJira = createFakeJira({
    existing: [
      { key: 'PAY-1', project: 'PAY' },
      { key: 'CHK-1', project: 'CHK' },
      { key: 'LED-1', project: 'LED' },
    ],
  });
  const jira = createJiraApi(fakeJira.request);
  const kv = createMemoryKv({ [REGISTRY_KEY]: demoRegistry() });
  const stores = createStores(kv);

  const ids = { provider: '10001', checkout: '10002', ledger: '10003' };
  const record = applyIssueKeys(demoRecord(), [
    { consumerId: null, issueKey: 'PAY-1', issueId: withIds ? ids.provider : null },
    { consumerId: 'checkout', issueKey: 'CHK-1', issueId: withIds ? ids.checkout : null },
    { consumerId: 'ledger', issueKey: 'LED-1', issueId: withIds ? ids.ledger : null },
  ], NOW);
  await stores.saveRecord(record);
  for (const [consumerId, issueId] of [[null, ids.provider], ['checkout', ids.checkout], ['ledger', ids.ledger]]) {
    await stores.saveIssueLink(issueId, { repository: record.repository, pullRequestId: record.pullRequestId, consumerId });
  }

  const lines = [];
  const logger = {
    info: (event, f) => lines.push({ event, ...f }),
    warn: (event, f) => lines.push({ event, ...f }),
    error: (event, f) => lines.push({ event, ...f }),
  };
  const panel = createPanelActions({ stores, now: () => NOW, jira, logger });
  const actions = createRovoActions({ stores, logger, clock: () => 0, panel, jira });
  return { actions, stores, fakeJira, lines };
}

const ledgerState = async (stores) => (await stores.getRecord(REPOSITORY_UUID, 2)).teams.find((t) => t.consumerId === 'ledger');

describe('reading the work item the person names', () => {
  test('keys in the ways people and AI clients write them', () => {
    assert.equal(parseWorkItemKey('LED-1'), 'LED-1');
    assert.equal(parseWorkItemKey(' led-1 '), 'LED-1');
    assert.equal(parseWorkItemKey('`LED-1`.'), 'LED-1');
    assert.equal(parseWorkItemKey('"CHK-12"'), 'CHK-12');
    assert.equal(parseWorkItemKey('https://example.atlassian.net/browse/LED-1'), 'LED-1');
  });

  test('anything else is not a key', () => {
    for (const value of ['', 'Ledger', 'LED', 'LED-0', 'LED-1 and CHK-1', 42, null, undefined, ['LED-1']]) {
      assert.equal(parseWorkItemKey(value), null, String(value));
    }
  });

  test('finds the team, or says it is the provider work item', () => {
    const record = applyIssueKeys(demoRecord(), [
      { consumerId: null, issueKey: 'PAY-1' },
      { consumerId: 'ledger', issueKey: 'LED-1' },
    ], NOW);
    assert.equal(findWorkItem([record], 'LED-1')?.team?.team, 'Ledger');
    assert.equal(findWorkItem([record], 'PAY-1')?.team, null);
    assert.equal(findWorkItem([record], 'LED-9'), null);
  });
});

describe('acknowledge-change', () => {
  test('the owner acknowledges in Rovo: saved, commented, and the answer says who is still waiting', async () => {
    const { actions, stores, fakeJira, lines } = await setup();

    const answer = await actions.acknowledgeChange(...as(LEDGER_OWNER, { workItem: 'LED-1' }));

    assert.equal(answer.acknowledged, true);
    assert.equal(answer.acknowledgedNow, true);
    assert.equal(answer.team, 'Ledger');
    assert.equal(answer.allAcknowledged, false);
    assert.equal(
      answer.summary,
      'Done: Ledger acknowledged the Payments API changes in vr-codegeist/payments-api PR #2 (LED-1). Still waiting for Checkout (CHK-1).',
    );

    const saved = await ledgerState(stores);
    assert.equal(saved.acknowledgement.accountId, LEDGER_OWNER);
    assert.equal(saved.acknowledgement.via, 'rovo');

    const comment = JSON.stringify(fakeJira.byId('10003').comments.at(-1));
    assert.match(comment, /712020:ledger-owner/);
    assert.match(comment, /by asking the Blast Radius agent in Rovo/);
    assert.ok(lines.some((l) => l.event === 'panel.acknowledged' && l.via === 'rovo'));
    assert.ok(lines.some((l) => l.event === 'rovo.action' && l.action === 'acknowledge-change' && l.ok));
  });

  test('the last team to acknowledge hears that the check will pass', async () => {
    const { actions, stores } = await setup();
    await actions.acknowledgeChange(...as(CHECKOUT_OWNER, { workItem: 'CHK-1' }));
    const answer = await actions.acknowledgeChange(...as(LEDGER_OWNER, { workItem: 'led-1' }));
    assert.equal(answer.allAcknowledged, true);
    assert.match(answer.summary, /Every affected team has acknowledged/);
    assert.equal(buildVerdict(await stores.getRecord(REPOSITORY_UUID, 2)).verdict, 'passed');
  });

  test('only the registered owner: anyone else is refused and nothing changes', async () => {
    const { actions, stores, fakeJira } = await setup();
    for (const who of [STRANGER, CHECKOUT_OWNER]) {
      const answer = await actions.acknowledgeChange(...as(who, { workItem: 'LED-1' }));
      assert.match(answer.error, /^Nothing was acknowledged\. Only the team owner/);
    }
    assert.equal((await ledgerState(stores)).acknowledgement, null);
    assert.equal(fakeJira.byId('10003').comments.length, 0);
  });

  test('the user comes from the Forge context only, never from an input', async () => {
    const { actions, stores } = await setup();
    const spoofed = await actions.acknowledgeChange({ workItem: 'LED-1', accountId: LEDGER_OWNER, context: { accountId: STRANGER } }, {});
    assert.match(spoofed.error, /Only the team owner/);
    const nobody = await actions.acknowledgeChange({ workItem: 'LED-1', accountId: LEDGER_OWNER }, {});
    assert.match(nobody.error, /could not tell who is asking/);
    assert.equal((await ledgerState(stores)).acknowledgement, null);
  });

  test('asking twice is harmless and says so', async () => {
    const { actions, stores, fakeJira } = await setup();
    await actions.acknowledgeChange(...as(LEDGER_OWNER, { workItem: 'LED-1' }));
    const historyBefore = (await stores.getRecord(REPOSITORY_UUID, 2)).history.length;

    const again = await actions.acknowledgeChange(...as(LEDGER_OWNER, { workItem: 'LED-1' }));
    assert.equal(again.acknowledgedNow, false);
    assert.match(again.summary, /^Ledger had already acknowledged these changes on 2026-12-08, so nothing was changed\./);
    assert.equal((await stores.getRecord(REPOSITORY_UUID, 2)).history.length, historyBefore);
    assert.equal(fakeJira.byId('10003').comments.length, 1);
  });

  test('clear answers for a missing key, an unknown work item and the provider work item', async () => {
    const { actions } = await setup();
    assert.match((await actions.acknowledgeChange(...as(LEDGER_OWNER, { workItem: 'Ledger' }))).error, /by its key \(for example LED-1\)/);
    assert.match((await actions.acknowledgeChange(...as(LEDGER_OWNER, {}))).error, /by its key/);
    assert.match((await actions.acknowledgeChange(...as(LEDGER_OWNER, { workItem: 'LED-99' }))).error, /LED-99 is not a work item Blast Radius created/);
    assert.equal(
      (await actions.acknowledgeChange(...as(LEDGER_OWNER, { workItem: 'PAY-1' }))).error,
      'PAY-1 is the provider work item for PR #2. Each affected team acknowledges on its own migration work item: Checkout (CHK-1), Ledger (LED-1).',
    );
  });

  test('records saved before work item ids were stored: the id is looked up in Jira', async () => {
    const { actions, stores, fakeJira } = await setup({ withIds: false });
    const answer = await actions.acknowledgeChange(...as(LEDGER_OWNER, { workItem: 'LED-1' }));
    assert.equal(answer.acknowledgedNow, true);
    assert.ok(fakeJira.calls.some((c) => c.method === 'GET' && c.path.startsWith('/rest/api/3/issue/LED-1')));
    assert.equal((await ledgerState(stores)).acknowledgement.via, 'rovo');
  });

  test('a failed comment does not undo the acknowledgement', async () => {
    const { stores, lines } = await setup();
    const failing = createJiraApi(createFakeJira({ fail: () => 500 }).request);
    const panel = createPanelActions({ stores, now: () => NOW, jira: failing, logger: { info() {}, warn: (event) => lines.push({ event }) } });
    const withFailingJira = createRovoActions({ stores, logger: { info() {}, error() {} }, panel, jira: failing });

    const answer = await withFailingJira.acknowledgeChange(...as(LEDGER_OWNER, { workItem: 'LED-1' }));
    assert.equal(answer.acknowledgedNow, true);
    assert.ok(lines.some((l) => l.event === 'panel.comment_failed'));
    assert.equal((await ledgerState(stores)).acknowledgement.accountId, LEDGER_OWNER);
  });

  test('without the panel logic (misconfigured) it refuses instead of guessing', async () => {
    const kv = createMemoryKv({ [REGISTRY_KEY]: demoRegistry() });
    const actions = createRovoActions({ stores: createStores(kv), logger: { info() {}, error() {} } });
    assert.match((await actions.acknowledgeChange(...as(LEDGER_OWNER, { workItem: 'LED-1' }))).error, /not available here/);
  });
});
