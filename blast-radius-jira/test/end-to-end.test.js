/**
 * End-to-end test across BOTH apps, with no network:
 *
 *   fake Bitbucket API, then real Bitbucket merge check, then signed request
 *     then real Jira web trigger (in-memory storage), then verdict, then message on the PR
 *
 * This catches the two apps drifting apart (e.g. Bitbucket sending a field
 * the Jira app rejects), which unit tests in each app alone can't.
 * Run with:  npm test   (needs `npm install` in blast-radius-bitbucket too)
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import crypto from 'node:crypto';

// The Bitbucket app's real code and its fake Bitbucket API.
import { createMergeCheck } from '../../blast-radius-bitbucket/src/merge-check.js';
import { createBitbucketClient } from '../../blast-radius-bitbucket/src/bitbucket/bitbucket-client.js';
import { createJiraClient } from '../../blast-radius-bitbucket/src/jira/jira-client.js';
import { createFakeBitbucket, WORKSPACE, REPOSITORY } from '../../blast-radius-bitbucket/test/helpers/fake-bitbucket.js';
import { createPullRequestClosedHandler } from '../../blast-radius-bitbucket/src/pull-request-closed.js';
import { createConnectionStore, currentConnection } from '../../blast-radius-bitbucket/src/connection/connection-store.js';
import { createSettingsActions } from '../../blast-radius-bitbucket/src/connection/settings-actions.js';

// The Jira app's real code.
import { createIngestHandler } from '../src/webtrigger/handle-ingest.js';
import { createStores, REGISTRY_KEY } from '../src/storage/stores.js';
import { createConnection } from '../src/connection/connection.js';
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

describe('Bitbucket app and Jira app', () => {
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
    assert.match(result.message, /connection code was replaced or removed/);
  });
});

describe('Bitbucket app and Jira app: merged and declined', () => {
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

describe('Bitbucket app and Jira app: pairing with a connection code', () => {
  const TRIGGER_URL = 'https://0b1c2d3e-0000-4000-8000-000000000001.webtrigger.atlassian.app/public/AbCdEf123';

  /**
   * One Jira site (with its own connection) and one Bitbucket workspace
   * (with its own secret storage), joined by an in-process "network".
   */
  function pairApps() {
    const jiraKv = createMemoryKv({ [REGISTRY_KEY]: demoRegistry() });
    let n = 0;
    const connection = createConnection({
      kvs: jiraKv,
      getTriggerUrl: async () => TRIGGER_URL,
      randomSecret: () => crypto.randomBytes(32).toString('base64url') + String(n++),
    });
    const jiraSite = createFakeJira();
    const ingest = createIngestHandler({
      getSecret: () => connection.signingSecret(),
      connection,
      stores: createStores(jiraKv),
      now: () => new Date(),
      logger: silentLogger,
      syncWorkItems: createWorkItemSync({ jira: createJiraApi(jiraSite.request), logger: silentLogger }),
      jira: createJiraApi(jiraSite.request),
    });
    const urlsCalled = [];
    const fetch = async (url, init) => {
      urlsCalled.push(url);
      const headers = Object.fromEntries(Object.entries(init.headers).map(([name, value]) => [name.toLowerCase(), [value]]));
      const response = await ingest({ body: init.body, headers });
      return { ok: response.statusCode < 300, status: response.statusCode, text: async () => response.body };
    };

    // The Bitbucket workspace: its settings page and its merge check, both
    // reading the connection from the workspace's own secret storage.
    const workspaceStore = createConnectionStore(createMemoryKv());
    const settings = createSettingsActions({
      store: workspaceStore,
      createClient: (saved) => createJiraClient({ ...saved, fetch }),
      logger: silentLogger,
    });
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
    /** What src/index.js does on each check: read the connection, then run. */
    const mergeCheck = async (event) => {
      const saved = await currentConnection(workspaceStore, {});
      const jira = saved ? createJiraClient({ ...saved, fetch }) : null;
      return createMergeCheck({ bitbucket: createBitbucketClient(bitbucket.request), jira, logger: silentLogger })(event);
    };
    return { connection, settings, mergeCheck, urlsCalled, jiraSite };
  }

  test('Jira code, then pasted in Bitbucket, then tested, then saved, then the PR check uses it', async () => {
    const { connection, settings, mergeCheck, urlsCalled, jiraSite } = pairApps();

    // Before pairing: the breaking PR fails with a "connect me" message.
    const before = await mergeCheck(EVENT);
    assert.equal(before.success, false);
    assert.match(before.message, /isn't connected to Jira yet/);
    assert.equal(urlsCalled.length, 0);

    // Jira admin creates a code; Bitbucket admin pastes it (with a stray line break).
    const { code } = await connection.createCode('jira-admin');
    const saved = await settings.save(`${code.slice(0, 20)}\n${code.slice(20)}  `, 'bitbucket-admin');
    assert.equal(saved.ok, true, saved.error);
    assert.equal(saved.message, 'Connected to Jira. It watches 1 API: Payments API (vr-codegeist/payments-api).');
    assert.deepEqual(saved.view, { connected: true, savedAt: saved.view.savedAt, usingAppVariables: false });
    assert.equal((await connection.status()).lastMessage?.type, 'connection_test');

    // The merge check now reaches THIS Jira site, signed with ITS secret.
    const after = await mergeCheck(EVENT);
    assert.equal(after.success, false);
    assert.match(after.message, /^Waiting for Checkout \(CHK-1\) and Ledger \(LED-1\) to acknowledge\./);
    assert.ok(urlsCalled.every((url) => url === TRIGGER_URL));
    assert.deepEqual([...jiraSite.issues.keys()], ['PAY-1', 'CHK-1', 'LED-1']);
  });

  test('a replaced code stops working at once; a wrong code is never saved', async () => {
    const { connection, settings, mergeCheck } = pairApps();
    const first = (await connection.createCode('jira-admin')).code;
    assert.equal((await settings.save(first, 'bitbucket-admin')).ok, true);

    // The Jira admin creates a new code (e.g. the old one leaked).
    const second = (await connection.createCode('jira-admin')).code;
    const tested = await settings.test();
    assert.equal(tested.ok, false);
    assert.match(tested.error, /replaced by a newer one or removed/);
    assert.match((await mergeCheck(EVENT)).message, /connection code was replaced or removed/);

    // Pasting the OLD code again is refused and not saved; the new one works.
    const retry = await settings.save(first, 'bitbucket-admin');
    assert.equal(retry.ok, false);
    assert.match(retry.error, /^Not saved\./);
    assert.equal((await settings.save(second, 'bitbucket-admin')).ok, true);
    assert.equal((await mergeCheck(EVENT)).success, false); // blocked by teams, not by the connection
    assert.match((await mergeCheck(EVENT)).message, /to acknowledge/);
  });
});
