/**
 * Tests for step 3c: the Jira API client, work item contents, and creating
 * the provider + migration work items for a PR.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { createJiraApi, JiraApiError } from '../src/jira/jira-api.js';
import {
  APP_LABEL,
  workItemRef,
  pullRequestUrl,
  providerSummary,
  migrationSummary,
  providerDescription,
  migrationDescription,
} from '../src/work-items/content.js';
import { createWorkItemSync, needsWorkItems, ISSUE_PROPERTY } from '../src/work-items/sync-work-items.js';
import { applyIssueKeys, withIssueKey } from '../src/domain/pr-record.js';
import { createFakeJira } from './helpers/fake-jira.js';
import { demoRecord, CHECKOUT_OWNER, LEDGER_OWNER } from './helpers/demo.js';

const NOW = new Date('2026-12-05T10:00:00Z');

function memoryLogger() {
  const lines = [];
  const at = (level) => (event, fields = {}) => lines.push({ level, event, ...fields });
  return { logger: { info: at('info'), warn: at('warn'), error: at('error') }, lines };
}

/** A sync over a fake Jira. */
function setup(fakeOptions = {}, syncOptions = {}) {
  const fake = createFakeJira(fakeOptions);
  const { logger, lines } = memoryLogger();
  const sync = createWorkItemSync({ jira: createJiraApi(fake.request), logger, ...syncOptions });
  return { fake, sync, lines };
}

/** Every text node in an ADF document. */
function textNodes(node) {
  if (!node || typeof node !== 'object') return [];
  const own = node.type === 'text' ? [node] : [];
  return [...own, ...(node.content ?? []).flatMap(textNodes)];
}
const plainText = (adf) => textNodes(adf).map((node) => node.text).join('');

// ---------------------------------------------------------------------------

describe('Jira API client', () => {
  test('creates a work item as a Task, assigned to the given person', async () => {
    const fake = createFakeJira();
    const jira = createJiraApi(fake.request);
    const typeId = await jira.getIssueTypeId('CHK');
    assert.equal(typeId, '10001', 'Task, not Epic or Subtask');

    const created = await jira.createIssue({
      projectKey: 'CHK', issueTypeId: typeId, summary: 'S', description: { type: 'doc', version: 1, content: [] },
      labels: ['blast-radius'], assigneeAccountId: CHECKOUT_OWNER,
    });
    assert.deepEqual(created, { id: '10001', key: 'CHK-1' });
    assert.equal(fake.issues.get('CHK-1').assignee, CHECKOUT_OWNER);
  });

  test('if the owner cannot be assigned, creates the work item unassigned', async () => {
    const fake = createFakeJira({ assignable: [] });
    const { key } = await createJiraApi(fake.request).createIssue({
      projectKey: 'CHK', issueTypeId: '10001', summary: 'S', description: {}, labels: [], assigneeAccountId: CHECKOUT_OWNER,
    });
    assert.equal(fake.issues.get(key).assignee, null);
    assert.equal(fake.calls.filter((c) => c.path === '/rest/api/3/issue').length, 2);
  });

  test('other errors carry the status and Jira\'s error text', async () => {
    const fake = createFakeJira({ fail: ({ path }) => (path === '/rest/api/3/issue' ? 403 : null) });
    await assert.rejects(
      createJiraApi(fake.request).createIssue({ projectKey: 'CHK', issueTypeId: '1', summary: 'S', description: {}, labels: [] }),
      (error) => error instanceof JiraApiError && error.status === 403 && error.details.includes('injected 403'),
    );
  });

  test('a missing work item is null, not an error', async () => {
    const jira = createJiraApi(createFakeJira({ existing: [{ key: 'PAY-7', project: 'PAY' }] }).request);
    assert.deepEqual(await jira.getIssue('PAY-7'), { id: '10001', key: 'PAY-7' });
    assert.equal(await jira.getIssue('PAY-99'), null);
  });

  test('refuses unsafe values before sending anything (no JQL or path injection)', async () => {
    const fake = createFakeJira();
    const jira = createJiraApi(fake.request);
    await assert.rejects(jira.findWorkItemByRef('blast-radius', 'x" OR project = SECRET'), JiraApiError);
    await assert.rejects(jira.findWorkItemByRef('blast-radius] OR x', 'blast-radius-abc'), JiraApiError);
    await assert.rejects(
      jira.createIssue({ projectKey: 'CHK', issueTypeId: '1', summary: 'S', description: {}, labels: [], properties: [{ key: 'Bad Key', value: {} }] }),
      JiraApiError,
    );
    await assert.rejects(jira.getIssue('../../admin'), JiraApiError);
    await assert.rejects(jira.setIssueProperty('1/../2', 'blast-radius', {}), JiraApiError);
    await assert.rejects(jira.setIssueProperty('10001', 'Bad Key', {}), JiraApiError);
    await assert.rejects(jira.addComment('abc', {}), JiraApiError);
    await assert.rejects(jira.getIssueTypeId('pay'), JiraApiError);
    await assert.rejects(jira.linkIssues('PAY-1', 'nope'), JiraApiError);
    assert.equal(fake.calls.length, 0);
  });

  test('a space with no usable work item type fails clearly', async () => {
    const jira = createJiraApi(async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ issueTypes: [{ id: '1', name: 'Subtask', subtask: true }] }) }));
    await assert.rejects(jira.getIssueTypeId('CHK'), /No work item type/);
  });

  test('an unreadable reply fails with status 0', async () => {
    const jira = createJiraApi(async () => ({ ok: true, status: 200, text: async () => '<html>' }));
    await assert.rejects(jira.getIssue('PAY-1'), (error) => error instanceof JiraApiError && error.status === 0);
  });
});

// ---------------------------------------------------------------------------

describe('work item content', () => {
  const record = demoRecord();
  const checkout = record.teams.find((t) => t.consumerId === 'checkout');

  test('summaries name the PR, the API and the team', () => {
    assert.equal(providerSummary(record), 'API change: Simplify refunds: drop reason, require currency (PR #2)');
    assert.equal(migrationSummary(record, checkout), 'Migrate Checkout for Payments API change (PR #2)');
  });

  test('summaries stay on one line and within Jira\'s 255-character limit', () => {
    const long = demoRecord({ pullRequestTitle: `Line one\nline two ${'x'.repeat(300)}` });
    const result = providerSummary(long);
    assert.ok(result.length <= 255);
    assert.ok(!result.includes('\n'));
  });

  test('work item ids are stable per (PR, team) and differ between teams and PRs', () => {
    const provider = workItemRef(record, null);
    assert.match(provider, /^blast-radius-[0-9a-f]{12}$/);
    assert.equal(provider, workItemRef(demoRecord(), null));
    assert.notEqual(provider, workItemRef(record, 'checkout'));
    assert.notEqual(provider, workItemRef(demoRecord({ pullRequestId: 3 }), null));
  });

  test('the migration description says exactly what breaks for that team and how to acknowledge', () => {
    const text = plainText(migrationDescription({ ...record, providerIssueKey: 'PAY-1' }, checkout));
    assert.match(text, /POST \/refunds Request body: field "currency" is now required/);
    assert.match(text, /POST \/refunds Response 201: field "reason" was removed/);
    assert.doesNotMatch(text, /refundId/, 'Ledger-only changes are not listed for Checkout');
    assert.match(text, /Acknowledge/);
    assert.match(text, /Provider work item: PAY-1/);
  });

  test('the provider description lists affected teams and each change once', () => {
    const text = plainText(providerDescription(record));
    assert.match(text, /Checkout \(CHK\): 2 breaking changes/);
    assert.match(text, /Ledger \(LED\): 2 breaking changes/);
    assert.equal(text.match(/field "currency" is now required/g).length, 1);
  });

  test('descriptions are valid ADF: no empty text nodes, PR link present', () => {
    for (const adf of [providerDescription(demoRecord({ pullRequestTitle: '' })), migrationDescription(record, checkout)]) {
      assert.equal(adf.type, 'doc');
      assert.equal(adf.version, 1);
      assert.ok(textNodes(adf).every((node) => typeof node.text === 'string' && node.text.length > 0));
      const links = textNodes(adf).flatMap((node) => node.marks ?? []).filter((mark) => mark.type === 'link');
      assert.deepEqual(links.map((mark) => mark.attrs.href), [pullRequestUrl(record)]);
    }
    assert.equal(pullRequestUrl(record), 'https://bitbucket.org/vr-codegeist/payments-api/pull-requests/2');
  });
});

// ---------------------------------------------------------------------------

describe('creating work items for a PR', () => {
  test('demo PR: provider item in PAY, one migration item per team, assigned and linked', async () => {
    const { fake, sync } = setup();
    const result = await sync(demoRecord());

    assert.deepEqual(result, {
      assigned: [
        { consumerId: null, issueKey: 'PAY-1', issueId: '10001' },
        { consumerId: 'checkout', issueKey: 'CHK-1', issueId: '10002' },
        { consumerId: 'ledger', issueKey: 'LED-1', issueId: '10003' },
      ],
      failures: 0,
      complete: true,
    });
    // Each work item carries the hidden tag the panel's display condition looks for.
    // It also holds the id used to find the work item again, instead of a visible label.
    assert.deepEqual(fake.issues.get('PAY-1').properties[ISSUE_PROPERTY], { version: 1, role: 'provider', ref: workItemRef(demoRecord(), null) });
    assert.deepEqual(fake.issues.get('CHK-1').properties[ISSUE_PROPERTY], { version: 1, role: 'migration', ref: workItemRef(demoRecord(), 'checkout') });
    // The only label people see is the readable one.
    assert.ok([...fake.issues.values()].every((issue) => issue.labels.length === 1 && issue.labels[0] === APP_LABEL));
    // The tag is sent with the create request itself, so it can't be missing.
    const creates = fake.calls.filter((call) => call.method === 'POST' && call.path === '/rest/api/3/issue');
    assert.ok(creates.every((call) => call.body.properties?.[0]?.key === ISSUE_PROPERTY && call.body.properties[0].value.ref));
    assert.equal(fake.issues.get('CHK-1').assignee, CHECKOUT_OWNER);
    assert.equal(fake.issues.get('LED-1').assignee, LEDGER_OWNER);
    assert.ok(fake.issues.get('CHK-1').labels.includes(APP_LABEL));
    assert.deepEqual(fake.links, [
      { type: 'Relates', from: 'CHK-1', to: 'PAY-1' },
      { type: 'Relates', from: 'LED-1', to: 'PAY-1' },
    ]);
  });

  test('a Jira key in the PR title is used as the provider work item', async () => {
    const { fake, sync } = setup({ existing: [{ key: 'PAY-7', project: 'PAY' }] });
    const result = await sync(demoRecord({ pullRequestTitle: 'PAY-7: Simplify refunds' }));
    assert.deepEqual(result.assigned[0], { consumerId: null, issueKey: 'PAY-7', issueId: '10001' });
    assert.equal([...fake.issues.keys()].filter((key) => key.startsWith('PAY-')).length, 1, 'no new provider item');
  });

  test('a key in the branch name works too; a key that does not exist is ignored', async () => {
    const { fake, sync, lines } = setup();
    const result = await sync(demoRecord({ sourceBranch: 'PAY-99-remove-reason' }));
    assert.equal(result.assigned[0].issueKey, 'PAY-1', 'created, because PAY-99 does not exist');
    assert.ok(fake.issues.has('PAY-1'));
    assert.ok(lines.some((line) => line.event === 'workitems.named_issue_missing'));
  });

  test('never duplicates: a retry after a lost save finds the work items by label', async () => {
    const { fake, sync } = setup();
    await sync(demoRecord());
    const again = await sync(demoRecord()); // same PR, keys not saved on the record
    assert.deepEqual(again.assigned.map((a) => a.issueKey), ['PAY-1', 'CHK-1', 'LED-1']);
    assert.equal(fake.issues.size, 3);
  });

  test('nothing to do once every work item exists', () => {
    let record = demoRecord();
    assert.equal(needsWorkItems(record), true);
    record = applyIssueKeys(record, [
      { consumerId: null, issueKey: 'PAY-1' },
      { consumerId: 'checkout', issueKey: 'CHK-1' },
      { consumerId: 'ledger', issueKey: 'LED-1' },
    ], NOW);
    assert.equal(needsWorkItems(record), true, 'keys without ids (not tagged yet) still need work');
    record = applyIssueKeys(record, [
      { consumerId: null, issueKey: 'PAY-1', issueId: '1' },
      { consumerId: 'checkout', issueKey: 'CHK-1', issueId: '2' },
      { consumerId: 'ledger', issueKey: 'LED-1', issueId: '3' },
    ], NOW);
    assert.equal(needsWorkItems(record), false);
  });

  test('work items made before tagging existed are tagged on the next check, nothing is created', async () => {
    const { fake, sync } = setup({
      existing: [{ key: 'PAY-1', project: 'PAY' }, { key: 'CHK-1', project: 'CHK' }, { key: 'LED-1', project: 'LED' }],
    });
    const old = applyIssueKeys(demoRecord(), [
      { consumerId: null, issueKey: 'PAY-1' },
      { consumerId: 'checkout', issueKey: 'CHK-1' },
      { consumerId: 'ledger', issueKey: 'LED-1' },
    ], NOW);
    const result = await sync(old);
    assert.deepEqual(result.assigned.map((a) => `${a.issueKey}=${a.issueId}`),['PAY-1=10001', 'CHK-1=10002', 'LED-1=10003']);
    assert.equal(fake.issues.size, 3);
    assert.equal(fake.links.length, 0, 'already linked when they were created');
    assert.ok([...fake.issues.values()].every((issue) => issue.properties[ISSUE_PROPERTY]));
  });

  test('if tagging fails, the key is kept but the id is not, so the next check retries the tag', async () => {
    const { sync } = setup({ fail: ({ method }) => (method === 'PUT' ? 503 : null) });
    const result = await sync(demoRecord());
    assert.deepEqual(result.assigned.map((a) => a.issueId), [null, null, null]);
    assert.equal(result.failures, 3);
    assert.equal(needsWorkItems(applyIssueKeys(demoRecord(), result.assigned, NOW)), true);
  });

  test('no work items when no team is affected, or when the PR is too big to analyse', () => {
    assert.equal(needsWorkItems({ ...demoRecord(), teams: [] }), false);
    assert.equal(needsWorkItems({ ...demoRecord(), truncated: true }), false);
  });

  test('one space failing does not stop the others; the failure is logged with a hint', async () => {
    const { fake, sync, lines } = setup({ fail: ({ path }) => (path.includes('/createmeta/CHK/') ? 403 : null) });
    const result = await sync(demoRecord());
    assert.deepEqual(result.assigned.map((a) => a.issueKey), ['PAY-1', 'LED-1']);
    assert.equal(result.failures, 1);
    assert.ok(!fake.issues.has('CHK-1'));
    const failure = lines.find((line) => line.event === 'workitems.step_failed');
    assert.equal(failure.status, 403);
    assert.equal(failure.team, 'checkout');
    assert.match(failure.hint, /permission/);
  });

  test('if the provider item fails, migration items are still created (and linked later)', async () => {
    const failing = setup({ fail: ({ path }) => (path.includes('/createmeta/PAY/') ? 500 : null) });
    const first = await failing.sync(demoRecord());
    assert.deepEqual(first.assigned.map((a) => a.issueKey), ['CHK-1', 'LED-1']);
    assert.equal(failing.fake.links.length, 0);

    // Next check: provider item created, and the existing team items get linked to it.
    const fake = createFakeJira({ existing: [{ key: 'CHK-1', project: 'CHK' }, { key: 'LED-1', project: 'LED' }] });
    const sync = createWorkItemSync({ jira: createJiraApi(fake.request), logger: memoryLogger().logger });
    const record = applyIssueKeys(demoRecord(), first.assigned, NOW);
    const second = await sync(record);
    assert.deepEqual(second.assigned, [{ consumerId: null, issueKey: 'PAY-1', issueId: '10003' }]);
    assert.deepEqual(fake.links.map((l) => `${l.from}->${l.to}`), ['CHK-1->PAY-1', 'LED-1->PAY-1']);
  });

  test('stops starting new work items when the time budget runs out', async () => {
    // Each clock reading moves time on by 1 s; the budget is 1.5 s.
    let ms = 0;
    const { fake, sync } = setup({}, { clock: () => (ms += 1000), budgetMs: 1500 });
    const result = await sync(demoRecord());
    assert.equal(result.complete, false);
    assert.deepEqual(result.assigned.map((a) => a.issueKey), ['PAY-1', 'CHK-1'], 'Ledger is left for the next check');
    assert.equal(fake.issues.size, 2);
    assert.deepEqual(fake.links.map((l) => `${l.from}->${l.to}`), ['CHK-1->PAY-1'], 'the created item is still linked');

    // The next check (with the saved keys) finishes the job.
    const record = applyIssueKeys(demoRecord(), result.assigned, NOW);
    const next = await createWorkItemSync({ jira: createJiraApi(fake.request), logger: memoryLogger().logger })(record);
    assert.deepEqual(next.assigned.map((a) => a.issueKey), ['LED-1']);
    assert.equal(next.complete, true);
  });
});

describe('saving work item keys on the record', () => {
  test('keys already on the record win; other fields are untouched', () => {
    const acked = { ...withIssueKey(demoRecord(), 'checkout', 'CHK-5', NOW) };
    const result = applyIssueKeys(acked, [
      { consumerId: 'checkout', issueKey: 'CHK-1' },
      { consumerId: 'ledger', issueKey: 'LED-1' },
      { consumerId: 'nobody', issueKey: 'X-1' },
    ], NOW);
    assert.equal(result.teams.find((t) => t.consumerId === 'checkout').issueKey, 'CHK-5');
    assert.equal(result.teams.find((t) => t.consumerId === 'ledger').issueKey, 'LED-1');
    assert.equal(result.history.at(-1).event, 'migration_issue_created');
  });
});

describe('finding work items again (no duplicates, no visible technical label)', () => {
  test('a second run finds the work items by their hidden id and creates nothing', async () => {
    const { fake, sync } = setup();
    await sync(demoRecord());
    const before = fake.issues.size;
    const again = await sync(demoRecord());
    assert.equal(fake.issues.size, before);
    assert.deepEqual(again.assigned.map((a) => a.issueKey), ['PAY-1', 'CHK-1', 'LED-1']);
  });

  test('work items from before 11 Dec 2026 (id in a label) are still found, and get the hidden id', async () => {
    const record = demoRecord();
    const { fake, sync } = setup({
      existing: [
        { key: 'PAY-1', project: 'PAY', labels: [APP_LABEL, workItemRef(record, null)] },
        { key: 'CHK-1', project: 'CHK', labels: [APP_LABEL, workItemRef(record, 'checkout')] },
        { key: 'LED-1', project: 'LED', labels: [APP_LABEL, workItemRef(record, 'ledger')] },
      ],
    });
    const result = await sync(record);
    assert.equal(fake.issues.size, 3, 'no duplicates');
    assert.deepEqual(result.assigned.map((a) => a.issueKey), ['PAY-1', 'CHK-1', 'LED-1']);
    assert.equal(fake.issues.get('CHK-1').properties[ISSUE_PROPERTY].ref, workItemRef(record, 'checkout'));
  });

  test('if Jira refuses the property search (index not ready), the label search still prevents duplicates', async () => {
    const record = demoRecord();
    const { fake, sync } = setup({
      propertySearch: false,
      existing: [{ key: 'CHK-1', project: 'CHK', labels: [APP_LABEL, workItemRef(record, 'checkout')] }],
    });
    const result = await sync(record);
    assert.equal(result.assigned.find((a) => a.consumerId === 'checkout').issueKey, 'CHK-1');
    assert.equal(result.failures, 0);
  });

  test('other search errors are not hidden', async () => {
    const jira = createJiraApi(createFakeJira({ fail: (call) => (call.path === '/rest/api/3/search/jql' ? 503 : null) }).request);
    await assert.rejects(jira.findWorkItemByRef(ISSUE_PROPERTY, 'blast-radius-abc'), (error) => error instanceof JiraApiError && error.status === 503);
  });
});
