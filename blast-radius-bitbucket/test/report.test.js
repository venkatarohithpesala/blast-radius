/**
 * The PR report (Bitbucket Code Insights): line numbers, what the report and
 * its annotations say, and publishing it from the merge check.
 * Run with:  npm test
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { findOperationLines, lineOfOperation } from '../src/report/operation-lines.js';
import { buildReport, REPORT_ID } from '../src/report/build-report.js';
import { createMergeCheck } from '../src/merge-check.js';
import { createBitbucketClient } from '../src/bitbucket/bitbucket-client.js';
import { createJiraClient } from '../src/jira/jira-client.js';
import { createFakeBitbucket, WORKSPACE, REPOSITORY } from './helpers/fake-bitbucket.js';

const fixture = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const AFTER = fixture('payments-after.yaml');

const EVENT = {
  workspace: { uuid: WORKSPACE },
  repository: { uuid: REPOSITORY },
  pullrequest: { id: 2 },
  trigger: { type: 'on-code-pushed' },
};

const DEMO_REPO = {
  commits: {
    base000: { 'openapi.yaml': fixture('payments-before.yaml') },
    head111: { 'openapi.yaml': AFTER },
  },
  diffstat: [{ status: 'modified', old: 'openapi.yaml', new: 'openapi.yaml' }],
};

/** What the Jira app answers for the demo PR before anyone acknowledged. */
const BLOCKED = {
  verdict: 'blocked',
  message: 'Waiting for acknowledgement from Checkout (CHK-1), Ledger (LED-1). Details in PAY-1.',
  affectedTeams: ['Checkout', 'Ledger'],
  providerWorkItem: 'PAY-1',
  teams: [
    { team: 'Checkout', project: 'CHK', workItem: 'CHK-1', acknowledged: false, operations: ['POST /refunds'] },
    { team: 'Ledger', project: 'LED', workItem: 'LED-1', acknowledged: false, operations: ['GET /refunds/{refundId}', 'GET /payments/{paymentId}/refunds'] },
  ],
};

/** The same, after Checkout acknowledged. */
const ONE_ACKNOWLEDGED = {
  ...BLOCKED,
  message: 'Waiting for acknowledgement from Ledger (LED-1). Details in PAY-1.',
  teams: [{ ...BLOCKED.teams[0], acknowledged: true }, BLOCKED.teams[1]],
};

function setup(repo, jiraReply) {
  const fake = createFakeBitbucket(repo);
  const fetch = async () => ({ ok: true, status: 200, text: async () => JSON.stringify(jiraReply) });
  const lines = [];
  const at = (level) => (event, fields = {}) => lines.push({ level, event, ...fields });
  const check = createMergeCheck({
    bitbucket: createBitbucketClient(fake.request),
    jira: createJiraClient({ url: 'https://trigger.example/x', secret: 's', fetch }),
    logger: { info: at('info'), warn: at('warn'), error: at('error') },
  });
  return { check, fake, lines, published: () => fake.reports.get(`head111/${REPORT_ID}`) };
}

describe('operation lines', () => {
  test('finds the line of each operation and path in the demo spec', () => {
    const lines = findOperationLines(AFTER);
    assert.equal(lineOfOperation(lines, 'POST', '/refunds'), 138);
    // Path parameter names don't matter.
    assert.equal(lineOfOperation(lines, 'GET', '/refunds/{id}'), 170);
    // An operation that is gone falls back to its path's line.
    assert.equal(lineOfOperation(lines, 'DELETE', '/refunds/{refundId}'), 162);
    assert.equal(lineOfOperation(lines, 'GET', '/nowhere'), null);
  });

  test('works for JSON contracts; unreadable files simply have no lines', () => {
    const json = '{\n  "openapi": "3.0.3",\n  "paths": {\n    "/a": {\n      "get": {}\n    }\n  }\n}';
    assert.equal(lineOfOperation(findOperationLines(json), 'GET', '/a'), 5);
    assert.deepEqual(findOperationLines('a: [unclosed'), {});
    assert.deepEqual(findOperationLines('paths: 5'), {});
    assert.deepEqual(findOperationLines(''), {});
    assert.deepEqual(findOperationLines(null), {});
  });
});

describe('building the report', () => {
  /** A hand-made analysis: one removed operation, one changed. */
  const analysis = {
    pullRequest: { id: 2, sourceCommit: 'head111' },
    contracts: [{ file: 'api/openapi.yaml', status: 'modified', breakingChangeCount: 2 }],
    breakingChanges: [
      { method: 'DELETE', path: '/gone', kind: 'operation_removed', detail: 'DELETE /gone was removed', contractFile: 'api/openapi.yaml' },
      { method: 'GET', path: '/items', kind: 'response_property_removed', detail: 'Response 200: field "x" was removed', contractFile: 'api/openapi.yaml' },
    ],
    problems: [],
    notes: [],
    operationLines: { 'api/openapi.yaml': { 'GET /items': 12, '* /items': 11 } },
  };

  test('an operation nobody uses: low severity, no line when it is gone from the file', () => {
    const { report, annotations } = buildReport({ analysis, verdict: null, success: true, message: 'ok' });
    assert.equal(report.result, 'PASSED');
    assert.deepEqual(report.data.find((d) => d.title === 'Affected teams').value, 'None');
    assert.equal(annotations[0].line, undefined);
    assert.equal(annotations[0].severity, 'LOW');
    assert.match(annotations[0].details, /No registered team uses this operation/);
    assert.equal(annotations[1].line, 12);
  });

  test('a contract that cannot be read: the report says why and fails', () => {
    const broken = { ...analysis, breakingChanges: [], problems: ['openapi.yaml can\'t be read: bad YAML'] };
    const { report, annotations } = buildReport({ analysis: broken, verdict: null, success: false, message: 'x' });
    assert.equal(report.result, 'FAILED');
    assert.equal(report.details, 'openapi.yaml can\'t be read: bad YAML');
    assert.deepEqual(annotations, []);
  });

  test('long texts are cut to a safe length; never more than 10 data fields', () => {
    const long = { ...analysis, breakingChanges: [{ ...analysis.breakingChanges[1], detail: 'y'.repeat(5000) }] };
    const verdict = { ...BLOCKED, message: 'm'.repeat(5000) };
    const { report, annotations } = buildReport({ analysis: long, verdict, success: false, message: 'short' });
    assert.ok(report.details.length <= 2000 && report.details.endsWith('…'));
    assert.ok(annotations[0].summary.length <= 450);
    assert.ok(report.data.length <= 10);
  });
});

describe('publishing from the merge check', () => {
  test('demo PR: a failed report naming the teams, with a warning on each changed line', async () => {
    const { check, published, lines } = setup(DEMO_REPO, BLOCKED);
    const result = await check(EVENT);
    assert.equal(result.success, false);

    const { report, annotations } = published();
    assert.equal(report.title, 'Blast Radius: API contract impact');
    assert.equal(report.result, 'FAILED');
    assert.match(report.details, /^4 breaking API changes in openapi\.yaml affect Checkout and Ledger\. Waiting for acknowledgement/);
    const data = Object.fromEntries(report.data.map((d) => [d.title, d.value]));
    assert.deepEqual(data, {
      'Safe to merge': false,
      'Breaking changes': 4,
      'Affected teams': 'Checkout, Ledger',
      Acknowledged: '0 of 2',
      'Waiting for': 'Checkout (CHK-1), Ledger (LED-1)',
      'Provider work item': 'PAY-1',
      'Contracts checked': 'openapi.yaml',
    });

    assert.equal(annotations.length, 4);
    const byLine = annotations.map((a) => `${a.line} ${a.severity} ${a.summary}`).sort();
    assert.deepEqual(byLine, [
      '121 HIGH Breaking: GET /payments/{paymentId}/refunds: Response 200: field "reason" in each list item was removed. Breaks Ledger (LED-1).',
      '138 HIGH Breaking: POST /refunds: Request body: field "currency" is now required. Breaks Checkout (CHK-1).',
      '138 HIGH Breaking: POST /refunds: Response 201: field "reason" was removed. Breaks Checkout (CHK-1).',
      '170 HIGH Breaking: GET /refunds/{refundId}: Response 200: field "reason" was removed. Breaks Ledger (LED-1).',
    ]);
    assert.ok(annotations.every((a) => a.path === 'openapi.yaml' && a.result === 'FAILED' && a.annotation_type === 'BUG'));
    assert.equal(new Set(annotations.map((a) => a.external_id)).size, 4);
    assert.ok(lines.some((l) => l.event === 'report.published' && l.annotations === 4));
  });

  test('after an acknowledgement, a rerun replaces the report: acknowledged changes are no longer failures', async () => {
    const first = setup(DEMO_REPO, BLOCKED);
    await first.check(EVENT);

    const { check, fake, published } = setup(DEMO_REPO, ONE_ACKNOWLEDGED);
    fake.reports.set(`head111/${REPORT_ID}`, first.published()); // the report from the first run
    await check(EVENT);

    assert.ok(fake.writes[0].startsWith('DELETE '), 'old report (and its annotations) removed first');
    const { report, annotations } = published();
    assert.equal(annotations.length, 4, 'no leftovers from the first run');
    assert.equal(Object.fromEntries(report.data.map((d) => [d.title, d.value])).Acknowledged, '1 of 2');
    const checkout = annotations.filter((a) => a.summary.includes('Checkout'));
    assert.ok(checkout.every((a) => a.severity === 'MEDIUM' && a.result === 'PASSED'));
    assert.match(checkout[0].details, /Checkout \(CHK-1\) \(acknowledged\)/);
  });

  test('all acknowledged: the report passes', async () => {
    const passed = { ...BLOCKED, verdict: 'passed', message: 'All affected teams acknowledged.', teams: BLOCKED.teams.map((t) => ({ ...t, acknowledged: true })) };
    const { check, published } = setup(DEMO_REPO, passed);
    assert.equal((await check(EVENT)).success, true);
    assert.equal(published().report.result, 'PASSED');
    assert.ok(!published().report.data.some((d) => d.title === 'Waiting for'));
  });

  test('with the report published, the check message leads with the decision and points to the report', async () => {
    const blocked = await setup(DEMO_REPO, ONE_ACKNOWLEDGED).check(EVENT);
    assert.deepEqual(blocked, {
      success: false,
      message:
        'Waiting for Ledger (LED-1) to acknowledge. 4 breaking API changes in openapi.yaml affect Checkout and Ledger. ' +
        'Details in the Blast Radius report on this pull request and in PAY-1.',
    });

    const both = await setup(DEMO_REPO, BLOCKED).check(EVENT);
    assert.match(both.message, /^Waiting for Checkout \(CHK-1\) and Ledger \(LED-1\) to acknowledge\. /);

    const passed = { ...BLOCKED, verdict: 'passed', message: 'x', teams: BLOCKED.teams.map((t) => ({ ...t, acknowledged: true })) };
    assert.deepEqual(await setup(DEMO_REPO, passed).check(EVENT), {
      success: true,
      message:
        'All affected teams acknowledged: Checkout (CHK-1), Ledger (LED-1). 4 breaking API changes in openapi.yaml. ' +
        'Details in the Blast Radius report on this pull request and in PAY-1.',
    });
  });

  test("blocked for another reason (e.g. too many changes): Jira's explanation leads", async () => {
    const tooBig = { ...BLOCKED, message: 'This PR has 400 breaking changes, too many to analyse safely. Split it into smaller PRs.', teams: BLOCKED.teams.map((t) => ({ ...t, acknowledged: true })) };
    const result = await setup(DEMO_REPO, tooBig).check(EVENT);
    assert.equal(result.success, false);
    assert.match(result.message, /^This PR has 400 breaking changes, too many to analyse safely\./);
  });

  test('a PR without contract files gets no report', async () => {
    const { check, fake } = setup({ commits: {}, diffstat: [{ status: 'modified', old: 'README.md', new: 'README.md' }] }, BLOCKED);
    assert.equal((await check(EVENT)).success, true);
    assert.deepEqual(fake.writes, []);
  });

  test('Bitbucket refusing the report never changes the check result', async () => {
    const { check, lines } = setup({ ...DEMO_REPO, failures: { '/reports/': 403 } }, BLOCKED);
    const result = await check(EVENT);
    assert.equal(result.success, false);
    assert.match(result.message, /Waiting for acknowledgement/);
    const failure = lines.find((l) => l.event === 'report.failed');
    assert.equal(failure.level, 'warn');
    assert.equal(failure.status, 403);
  });

  test('an older Jira app without team details: the report still lists the changes', async () => {
    const { check, published } = setup(DEMO_REPO, { verdict: 'blocked', message: 'Waiting.', affectedTeams: ['Checkout', 'Ledger'] });
    await check(EVENT);
    const { report, annotations } = published();
    assert.equal(report.result, 'FAILED');
    assert.equal(annotations.length, 4);
    assert.ok(annotations.every((a) => a.severity === 'LOW'));
  });
});
