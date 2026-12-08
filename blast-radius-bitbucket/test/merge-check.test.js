/**
 * End-to-end tests for the merge check: event in → { success, message } out.
 * Uses the real logic with a fake Bitbucket and a fake Jira.
 * Run with:  npm test
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { createMergeCheck } from '../src/merge-check.js';
import { createBitbucketClient, BitbucketApiError } from '../src/bitbucket/bitbucket-client.js';
import { createJiraClient, JiraClientError } from '../src/jira/jira-client.js';
import { readMergeCheckEvent } from '../src/merge-check-event.js';
import { buildCheckResult, buildErrorResult, MAX_MESSAGE_LENGTH } from '../src/merge-check-result.js';
import { createFakeBitbucket, WORKSPACE, REPOSITORY } from './helpers/fake-bitbucket.js';

const fixture = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const SECRET = 'super-secret-value';
const TRIGGER_URL = 'https://trigger.example/very-secret-path';

/** The event shape Bitbucket really sends (see src/merge-check-event.js). */
const EVENT = {
  workspace: { uuid: WORKSPACE },
  repository: { uuid: REPOSITORY },
  pullrequest: { id: 1 },
  trigger: { type: 'on-code-pushed' },
};

/** A demo repository: the PR removes refund.reason and requires currency. */
const DEMO_REPO = {
  commits: {
    base000: { 'openapi.yaml': fixture('payments-before.yaml') },
    head111: { 'openapi.yaml': fixture('payments-after.yaml') },
  },
  diffstat: [{ status: 'modified', old: 'openapi.yaml', new: 'openapi.yaml' }],
};

/** Collects log lines so tests can inspect them. */
function memoryLogger() {
  const lines = [];
  const at = (level) => (event, fields = {}) => lines.push(JSON.stringify({ level, event, ...fields }));
  return { logger: { info: at('info'), warn: at('warn'), error: at('error') }, lines };
}

/**
 * Build a merge check with fakes.
 * @param {object} repo                  Options for createFakeBitbucket.
 * @param {(payload: any) => any} [jiraReply]  What fake Jira answers (or throws).
 */
function setup(repo, jiraReply) {
  const bitbucketFake = createFakeBitbucket(repo);
  const jiraRequests = [];
  const fetch = async (_url, init) => {
    const payload = JSON.parse(init.body);
    jiraRequests.push({ headers: init.headers, payload });
    const reply = jiraReply ? jiraReply(payload) : { verdict: 'passed', message: '', affectedTeams: [] };
    if (reply instanceof Error) throw reply;
    return { ok: true, status: 200, text: async () => JSON.stringify(reply) };
  };
  const { logger, lines } = memoryLogger();
  const check = createMergeCheck({
    bitbucket: createBitbucketClient(bitbucketFake.request),
    jira: createJiraClient({ url: TRIGGER_URL, secret: SECRET, fetch }),
    logger,
  });
  return { check, jiraRequests, lines };
}

describe('merge check', () => {
  test('demo PR blocked by Jira, report unavailable: fails and the message itself lists the changes', async () => {
    // Bitbucket refuses the report, so the message must carry the details.
    const { check, jiraRequests } = setup({ ...DEMO_REPO, failures: { '/reports/': 403 } }, () => ({
      verdict: 'blocked',
      message: 'Waiting for owners to acknowledge in PAY-123.',
      affectedTeams: ['Checkout', 'Ledger'],
    }));

    const result = await check(EVENT);

    assert.equal(result.success, false);
    assert.match(result.message, /^4 breaking changes in openapi\.yaml: /);
    assert.match(result.message, /POST \/refunds \(Request body: field "currency" is now required\)/);
    assert.match(result.message, /and 1 more\./);
    assert.match(result.message, /Affected teams: Checkout, Ledger\. Waiting for owners to acknowledge in PAY-123\.$/);

    // What Jira received.
    assert.equal(jiraRequests.length, 1);
    const { payload, headers } = jiraRequests[0];
    assert.equal(payload.schemaVersion, 1);
    assert.equal(payload.repository, REPOSITORY);
    assert.equal(payload.repositoryName, 'vr-codegeist/payments-api');
    assert.equal(payload.sourceBranch, 'remove-refund-reason');
    assert.equal(payload.pullRequestId, 1);
    assert.equal(payload.totalBreakingChanges, 4);
    assert.deepEqual(Object.keys(payload.breakingChanges[0]).sort(), ['contractFile', 'detail', 'kind', 'method', 'path', 'subject']);
    assert.match(headers['x-blast-signature'], /^[0-9a-f]{64}$/);
  });

  test('demo PR passed by Jira (everyone acknowledged): succeeds', async () => {
    const { check } = setup(DEMO_REPO, () => ({ verdict: 'passed', message: 'All owners acknowledged.', affectedTeams: [] }));
    const result = await check(EVENT);
    assert.equal(result.success, true);
    // The report was published, so the message is short and points to it.
    assert.equal(
      result.message,
      'All owners acknowledged. 4 breaking API changes in openapi.yaml. Details in the Blast Radius report on this pull request.',
    );
  });

  test('no contract changes: passes without calling Jira', async () => {
    const { check, jiraRequests } = setup({ commits: {}, diffstat: [{ status: 'modified', old: 'README.md', new: 'README.md' }] });
    assert.deepEqual(await check(EVENT), { success: true, message: 'No API contract files changed in this PR.' });
    assert.equal(jiraRequests.length, 0);
  });

  test('safe contract change: passes without calling Jira', async () => {
    const before = fixture('payments-before.yaml');
    const { check, jiraRequests } = setup({
      commits: { base000: { 'openapi.yaml': before }, head111: { 'openapi.yaml': before.replace('version: 1.4.0', 'version: 1.5.0') } },
      diffstat: [{ status: 'modified', old: 'openapi.yaml', new: 'openapi.yaml' }],
    });
    assert.deepEqual(await check(EVENT), { success: true, message: 'Checked openapi.yaml: no breaking changes.' });
    assert.equal(jiraRequests.length, 0);
  });

  test('broken new contract: fails without calling Jira', async () => {
    const { check, jiraRequests } = setup({
      commits: { base000: { 'openapi.yaml': fixture('payments-before.yaml') }, head111: { 'openapi.yaml': 'openapi: [' } },
      diffstat: [{ status: 'modified', old: 'openapi.yaml', new: 'openapi.yaml' }],
    });
    const result = await check(EVENT);
    assert.equal(result.success, false);
    assert.match(result.message, /openapi\.yaml can't be read/);
    assert.equal(jiraRequests.length, 0);
  });

  test('missing repository permission: fails with an admin hint', async () => {
    const { check } = setup({ ...DEMO_REPO, failures: { '/merge-base/': 403 } });
    const result = await check(EVENT);
    assert.equal(result.success, false);
    assert.match(result.message, /doesn't have permission/);
  });

  test('Jira unreachable: fails closed, and no secret or URL is logged', async () => {
    const { check, lines } = setup(DEMO_REPO, () => new TypeError(`connect failed ${TRIGGER_URL}`));
    const result = await check(EVENT);

    assert.deepEqual(result, { success: false, message: "Blast Radius couldn't reach Jira. Re-run the check." });
    const logs = lines.join('\n');
    assert.ok(logs.includes('merge_check.failed'));
    assert.ok(!logs.includes(SECRET), 'secret must never be logged');
    assert.ok(!logs.includes('very-secret-path'), 'web trigger URL must never be logged');
  });

  test('not connected to Jira: a breaking PR fails with a "connect me" message', async () => {
    const { logger, lines } = memoryLogger();
    const check = createMergeCheck({ bitbucket: createBitbucketClient(createFakeBitbucket(DEMO_REPO).request), jira: null, logger });
    assert.deepEqual(await check(EVENT), {
      success: false,
      message:
        "Blast Radius found 4 breaking API changes, but this workspace isn't connected to Jira yet, so it can't tell " +
        'which teams are affected. A workspace admin can connect it in Workspace settings → Blast Radius.',
    });
    assert.ok(lines.some((line) => line.includes('merge_check.not_connected')));
  });

  test('not connected to Jira: PRs that break no API still pass', async () => {
    const { logger } = memoryLogger();
    const readmeOnly = { commits: { base000: {}, head111: {} }, diffstat: [{ status: 'modified', old: 'README.md', new: 'README.md' }] };
    const check = createMergeCheck({ bitbucket: createBitbucketClient(createFakeBitbucket(readmeOnly).request), jira: null, logger });
    assert.deepEqual(await check(EVENT), { success: true, message: 'No API contract files changed in this PR.' });
  });

  test('malformed event: fails without calling anything', async () => {
    const { check, jiraRequests } = setup(DEMO_REPO);
    const result = await check({ repository: { uuid: 'nope' } });
    assert.equal(result.success, false);
    assert.equal(jiraRequests.length, 0);
  });
});

describe('readMergeCheckEvent', () => {
  test('reads the real event shape', () => {
    assert.deepEqual(readMergeCheckEvent(EVENT), {
      workspace: WORKSPACE,
      repository: REPOSITORY,
      pullRequestId: 1,
      trigger: 'on-code-pushed',
    });
  });

  test('rejects missing or malformed IDs', () => {
    for (const bad of [
      null,
      {},
      { ...EVENT, workspace: { uuid: '7bff2d2a-4f70-4b0f-b663-f034cef63341' } }, // no braces
      { ...EVENT, repository: { uuid: '{../../etc}' } },
      { ...EVENT, pullrequest: { id: 0 } },
      { ...EVENT, pullrequest: { id: '1' } },
      { ...EVENT, pullrequest: { id: 1.5 } },
    ]) {
      assert.equal(readMergeCheckEvent(bad), null, JSON.stringify(bad));
    }
  });
});

describe('buildErrorResult', () => {
  test('every error type gets a specific, safe message and fails closed', () => {
    const cases = [
      [new BitbucketApiError(401, 'x'), /doesn't have permission/],
      [new BitbucketApiError(404, 'x'), /couldn't find this pull request/],
      [new BitbucketApiError(500, 'x'), /couldn't read the pull request from Bitbucket/],
      [new JiraClientError('http_error', 'x', 401), /connection code was replaced or removed/],
      [new JiraClientError('timeout', 'x'), /couldn't reach Jira/],
      [new JiraClientError('http_error', 'x', 500), /Jira couldn't process/],
      [new JiraClientError('bad_reply', 'x'), /Jira couldn't process/],
      [new Error('boom'), /unexpected error/],
      ['not even an error', /unexpected error/],
    ];
    for (const [error, expected] of cases) {
      const result = buildErrorResult(error);
      assert.equal(result.success, false);
      assert.match(result.message, expected);
    }
  });
});

describe('buildCheckResult', () => {
  test('long messages are cut to the limit', () => {
    const longDetail = 'x'.repeat(2000);
    const analysis = {
      pullRequest: {},
      mergeBase: 'b',
      contracts: [{ file: 'openapi.yaml', status: 'modified', breakingChangeCount: 1 }],
      breakingChanges: [{ method: 'GET', path: '/a', kind: 'type_changed', detail: longDetail, contractFile: 'openapi.yaml' }],
      problems: [],
      notes: [],
    };
    const result = buildCheckResult(analysis, { verdict: 'blocked', message: '', affectedTeams: [] });
    assert.equal(result.message.length, MAX_MESSAGE_LENGTH);
    assert.ok(result.message.endsWith('…'));
  });

  test('breaking changes without a verdict never pass', () => {
    const analysis = {
      pullRequest: {},
      mergeBase: 'b',
      contracts: [{ file: 'openapi.yaml', status: 'modified', breakingChangeCount: 1 }],
      breakingChanges: [{ method: 'GET', path: '/a', kind: 'type_changed', detail: 'd', contractFile: 'openapi.yaml' }],
      problems: [],
      notes: [],
    };
    assert.equal(buildCheckResult(analysis, null).success, false);
  });
});
