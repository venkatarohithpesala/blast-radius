/**
 * End-to-end test across BOTH apps, with no network:
 *
 *   fake Bitbucket API → real Bitbucket merge check → signed request
 *     → real Jira web trigger (in-memory storage) → verdict → message on the PR
 *
 * This catches the two apps drifting apart (e.g. Bitbucket sending a field
 * the Jira app rejects), which unit tests in each app alone can't.
 * Run with:  npm test   (needs `npm install` in blast-radius-bitbucket too)
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// The Bitbucket app's real code and its fake Bitbucket API.
import { createMergeCheck } from '../../blast-radius-bitbucket/src/merge-check.js';
import { createBitbucketClient } from '../../blast-radius-bitbucket/src/bitbucket/bitbucket-client.js';
import { createJiraClient } from '../../blast-radius-bitbucket/src/jira/jira-client.js';
import { createFakeBitbucket, WORKSPACE, REPOSITORY } from '../../blast-radius-bitbucket/test/helpers/fake-bitbucket.js';
import { createPullRequestClosedHandler } from '../../blast-radius-bitbucket/src/pull-request-closed.js';

// The Jira app's real code.
import { createIngestHandler } from '../src/webtrigger/handle-ingest.js';
import { createStores, REGISTRY_KEY } from '../src/storage/stores.js';
import { acknowledge } from '../src/domain/pr-record.js';
import { createJiraApi } from '../src/jira/jira-api.js';
import { createWorkItemSync } from '../src/work-items/sync-work-items.js';
import { createMemoryKv } from './helpers/memory-kv.js';
import { createFakeJira } from './helpers/fake-jira.js';
import { demoRegistry, CHECKOUT_OWNER, LEDGER_OWNER } from './helpers/demo.js';

const SECRET = 'shared-secret-for-tests';
const silentLogger = { info() {}, warn() {}, error() {} };

/** Real Bitbucket commit hashes are hexadecimal; the Jira app checks that. */
const COMMITS = { base: 'c3d4e5f6a7b8', main: 'b2c3d4e5f6a7', head: 'a1b2c3d4e5f6' };

const EVENT = {
  workspace: { uuid: WORKSPACE },
  repository: { uuid: REPOSITORY },
  pullrequest: { id: 2 },
  trigger: { type: 'on-code-pushed' },
};

const bitbucketFixture = (name) =>
  readFileSync(new URL(`../../blast-radius-bitbucket/test/fixtures/${name}`, import.meta.url), 'utf8');

/**
 * Wire both apps together through an in-process "network".
 * @param {{ jiraSecret?: string }} [options]  Give the Jira side a different secret to test mismatches.
 */
function connectApps({ jiraSecret = SECRET } = {}) {
  const stores = createStores(createMemoryKv({ [REGISTRY_KEY]: demoRegistry() }));
  const jiraSite = createFakeJira();
  const syncWorkItems = createWorkItemSync({ jira: createJiraApi(jiraSite.request), logger: silentLogger });
  const ingest = createIngestHandler({
    secret: jiraSecret,
    stores,
    now: () => new Date(),
    logger: silentLogger,
    syncWorkItems,
    jira: createJiraApi(jiraSite.request),
  });

  // The Bitbucket app's fetch goes straight into the Jira web trigger handler,
  // with headers shaped the way Forge delivers them (lower-case names, array values).
  const fetch = async (_url, init) => {
    const headers = Object.fromEntries(Object.entries(init.headers).map(([name, value]) => [name.toLowerCase(), [value]]));
    const response = await ingest({ body: init.body, headers });
    return { ok: response.statusCode < 300, status: response.statusCode, text: async () => response.body };
  };

  const bitbucket = createFakeBitbucket({
    source: COMMITS.head,
    destination: COMMITS.main,
    mergeBase: COMMITS.base,
    commits: {
      [COMMITS.base]: { 'openapi.yaml': bitbucketFixture('payments-before.yaml') },
      [COMMITS.head]: { 'openapi.yaml': bitbucketFixture('payments-after.yaml') },
    },
    diffstat: [{ status: 'modified', old: 'openapi.yaml', new: 'openapi.yaml' }],
  });

  const jiraClient = createJiraClient({ url: 'https://jira.example/trigger', secret: SECRET, fetch });
  const mergeCheck = createMergeCheck({
    bitbucket: createBitbucketClient(bitbucket.request),
    jira: jiraClient,
    logger: silentLogger,
  });
  /** The Bitbucket app's real "pull request merged / declined" handler. */
  const lines = [];
  const pullRequestClosed = createPullRequestClosedHandler({
    jira: jiraClient,
    logger: { info: (event, f) => lines.push({ event, ...f }), warn: (event, f) => lines.push({ event, ...f }), error: (event, f) => lines.push({ event, ...f }) },
  });
  /** The Blast Radius report Bitbucket would show on the PR (Code Insights). */
  const prReport = () => bitbucket.reports.get(`${COMMITS.head}/blast-radius`);
  return { mergeCheck, stores, jiraSite, prReport, pullRequestClosed, closedLog: lines };
}

describe('Bitbucket app ↔ Jira app', () => {
  test('the demo PR is blocked with the real teams and work items, then passes once both owners acknowledge', async () => {
    const { mergeCheck, stores, jiraSite, prReport } = connectApps();

    // 1. First check: blocked, naming the affected teams and their new work items.
    const first = await mergeCheck(EVENT);
    assert.equal(first.success, false, first.message);
    assert.equal(
      first.message,
      'Waiting for Checkout (CHK-1) and Ledger (LED-1) to acknowledge. 4 breaking API changes in openapi.yaml affect Checkout and Ledger. ' +
        'Details in the Blast Radius report on this pull request and in PAY-1.',
    );
    assert.deepEqual([...jiraSite.issues.keys()], ['PAY-1', 'CHK-1', 'LED-1']);

    // …and the PR's report shows the same, from the Jira app's real team details.
    const report = prReport();
    assert.equal(report.report.result, 'FAILED');
    assert.match(report.report.details, /^4 breaking API changes in openapi\.yaml affect Checkout and Ledger\. Waiting for/);
    assert.equal(report.annotations.length, 4);
    assert.ok(report.annotations.some((a) => a.line === 170 && /Breaks Ledger \(LED-1\)/.test(a.summary)));
    assert.ok(report.annotations.every((a) => a.severity === 'HIGH'));

    // 2. Both owners acknowledge (step 3d adds the button that does this).
    const now = new Date();
    let record = await stores.getRecord(REPOSITORY, 2);
    assert.ok(record);
    assert.equal(record.repositoryName, 'vr-codegeist/payments-api');
    assert.equal(record.sourceBranch, 'remove-refund-reason');
    for (const [team, owner] of [['checkout', CHECKOUT_OWNER], ['ledger', LEDGER_OWNER]]) {
      const result = acknowledge(record, team, owner, now);
      assert.ok(result.record, result.error ?? '');
      record = result.record;
    }
    await stores.saveRecord(record);

    // 3. The check runs again: it passes.
    const second = await mergeCheck(EVENT);
    assert.equal(second.success, true, second.message);
    assert.match(second.message, /^All affected teams acknowledged: Checkout \(CHK-1\), Ledger \(LED-1\)\. /);
    assert.equal(jiraSite.issues.size, 3, 'no duplicate work items on the second check');
    assert.equal(prReport().report.result, 'PASSED');
    assert.ok(prReport().annotations.every((a) => a.result === 'PASSED' && a.severity === 'MEDIUM'));
  });

  test('a wrong shared secret fails the check closed with a clear hint', async () => {
    const { mergeCheck } = connectApps({ jiraSecret: 'a-different-secret' });
    const result = await mergeCheck(EVENT);
    assert.equal(result.success, false);
    assert.match(result.message, /same shared secret/);
  });
});

describe('Bitbucket app ↔ Jira app: merged and declined', () => {
  const closedEvent = (eventType, state) => ({
    eventType,
    timestamp: new Date().toISOString(),
    workspace: { uuid: WORKSPACE },
    repository: { uuid: REPOSITORY, slug: 'payments-api' },
    pullrequest: { id: 2, state },
  });

  test('merged before Ledger acknowledged: Jira records it and warns Ledger on LED-1', async () => {
    const { mergeCheck, stores, jiraSite, pullRequestClosed, closedLog } = connectApps();
    await mergeCheck(EVENT);
    const record = await stores.getRecord(REPOSITORY, 2);
    await stores.saveRecord(acknowledge(record, 'checkout', CHECKOUT_OWNER, new Date()).record);

    await pullRequestClosed(closedEvent('avi:bitbucket:fulfilled:pullrequest', 'MERGED'));

    assert.deepEqual(closedLog.map((l) => [l.event, l.tracked]), [['pr_closed.reported', true]]);
    const saved = await stores.getRecord(REPOSITORY, 2);
    assert.equal(saved.state, 'merged');
    assert.deepEqual(saved.closedWithoutAcknowledgement, ['Ledger']);
    assert.match(JSON.stringify(jiraSite.issues.get('LED-1').comments), /was merged before Ledger acknowledged/);
    assert.deepEqual(jiraSite.issues.get('CHK-1').comments, [], 'Checkout had acknowledged: no warning');
    assert.match(JSON.stringify(jiraSite.issues.get('PAY-1').comments), /was merged before Ledger acknowledged/);
  });

  test('declined: Jira records it; a PR it never tracked is simply "not tracked"', async () => {
    const { mergeCheck, stores, pullRequestClosed, closedLog } = connectApps();
    await mergeCheck(EVENT);
    await pullRequestClosed(closedEvent('avi:bitbucket:rejected:pullrequest', 'DECLINED'));
    assert.equal((await stores.getRecord(REPOSITORY, 2)).state, 'declined');

    await pullRequestClosed({ ...closedEvent('avi:bitbucket:fulfilled:pullrequest', 'MERGED'), pullrequest: { id: 77, state: 'MERGED' } });
    assert.deepEqual(closedLog.map((l) => [l.event, l.pullRequestId, l.tracked]), [
      ['pr_closed.reported', 2, true],
      ['pr_closed.reported', 77, false],
    ]);
  });
});
