/**
 * The admin page's "Try it" tab: sample data and the demo actions.
 *
 * The demo runs the real engine (contract checker, then payload validation, then 
 * check processor, then work item sync) against in-memory storage and a fake Jira,
 * so these tests also prove the demo is not a scripted path: every ready-made
 * edit, and free edits, produce their results from the engine.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import {
  SAMPLE_API_ID,
  SAMPLE_CONSUMER_IDS,
  SAMPLE_CONTRACT,
  SAMPLE_EDITS,
  SAMPLE_REPOSITORY_UUID,
  applySampleEdit,
  isSampleRecord,
  sampleSpace,
  withSample,
  withoutSample,
} from '../src/demo/sample-data.js';
import { createDemoActions, MAX_CONTRACT_CHARS } from '../src/demo/demo-actions.js';
import { createCheckProcessor } from '../src/checks/check-processor.js';
import { createStores, REGISTRY_KEY } from '../src/storage/stores.js';
import { createJiraApi } from '../src/jira/jira-api.js';
import { createWorkItemSync } from '../src/work-items/sync-work-items.js';
import { acknowledge } from '../src/domain/pr-record.js';
import { checkContractChange } from '../src/rovo/queries.js';
import { pullRequestUrl, migrationDescription } from '../src/work-items/content.js';
import { emptyRegistry } from '../src/domain/registry.js';
import { createMemoryKv } from './helpers/memory-kv.js';
import { createFakeJira } from './helpers/fake-jira.js';
import { demoRegistry, demoRecord } from './helpers/demo.js';

const ADMIN = '712020:admin-trying-it';
const SPACE = 'KAN';
const silentLogger = { info() {}, warn() {}, error() {} };

/**
 * A demo wired like src/admin.js, with in-memory storage and a fake Jira.
 * @param {{ registry?: object, spaces?: Array<{ key: string, name: string }> }} [options]
 */
function setUpDemo({ registry = emptyRegistry(), spaces = [{ key: SPACE, name: 'Kanban space' }] } = {}) {
  const kv = createMemoryKv({ [REGISTRY_KEY]: registry });
  const stores = createStores(kv);
  const jiraSite = createFakeJira({ projects: [SPACE] });
  const jira = createJiraApi(jiraSite.request);
  let clock = new Date('2026-12-11T09:00:00Z');
  const now = () => clock;
  const checks = createCheckProcessor({
    stores,
    now,
    logger: silentLogger,
    syncWorkItems: createWorkItemSync({ jira, logger: silentLogger }),
    jira,
    source: 'demo',
  });
  const demo = createDemoActions({
    stores,
    checks,
    listSpaces: async () => spaces,
    now,
    logger: silentLogger,
    randomCommit: () => 'abcdef1234567',
  });
  return { demo, stores, kv, jiraSite, advance: (ms) => (clock = new Date(clock.getTime() + ms)) };
}

/** The tab's contract for a ready-made edit. */
function edited(id) {
  const contract = applySampleEdit(id);
  assert.ok(contract, `edit ${id} applies to the sample contract`);
  return contract;
}

describe('sample data', () => {
  test('every ready-made edit applies, and the engine finds what its description promises', () => {
    const { registry } = withSample(emptyRegistry(), SPACE, ADMIN);
    const expected = {
      'remove-refund-reason': ['Checkout (sample)', 'Ledger (sample)'],
      'require-customer-id': ['Checkout (sample)'],
      'remove-get-refund': ['Ledger (sample)'],
      'add-optional-field': [],
    };
    assert.deepEqual(SAMPLE_EDITS.map((e) => e.id).sort(), Object.keys(expected).sort());
    for (const edit of SAMPLE_EDITS) {
      const result = checkContractChange(registry, { beforeSpec: SAMPLE_CONTRACT, afterSpec: edited(edit.id), api: SAMPLE_API_ID });
      assert.ok(!('error' in result), `${edit.id}: ${result.error}`);
      assert.deepEqual(
        result.affectedTeams.map((t) => t.team).sort(),
        expected[edit.id],
        `${edit.id} affects the teams its description names`,
      );
      if (edit.id === 'add-optional-field') assert.equal(result.totalBreakingChanges, 0);
      else assert.ok(result.totalBreakingChanges > 0, `${edit.id} is breaking`);
    }
  });

  test('an unknown edit gives null', () => {
    assert.equal(applySampleEdit('nope'), null);
  });

  test('the sample is added next to a real registry and removed without touching it', () => {
    const real = demoRegistry();
    const { registry, errors } = withSample(real, SPACE, ADMIN);
    assert.deepEqual(errors, []);
    assert.equal(registry.apis.length, real.apis.length + 1);
    assert.equal(registry.consumers.length, real.consumers.length + 2);
    assert.equal(sampleSpace(registry), SPACE);
    assert.ok(registry.consumers.filter((c) => SAMPLE_CONSUMER_IDS.includes(c.id)).every((c) => c.owner === ADMIN && c.project === SPACE));
    assert.deepEqual(withoutSample(registry), real);
    assert.equal(sampleSpace(real), null);
  });

  test('adding the sample again moves it to the new space instead of duplicating it', () => {
    const once = withSample(emptyRegistry(), SPACE, ADMIN).registry;
    const twice = withSample(once, 'OPS', ADMIN).registry;
    assert.equal(twice.apis.length, 1);
    assert.equal(twice.consumers.length, 2);
    assert.equal(sampleSpace(twice), 'OPS');
  });

  test('sample pull requests have no Bitbucket link; real ones do', () => {
    const real = demoRecord();
    const sample = { ...real, repository: SAMPLE_REPOSITORY_UUID };
    assert.equal(isSampleRecord(sample), true);
    assert.equal(isSampleRecord(real), false);
    assert.equal(pullRequestUrl(sample), null);
    assert.match(pullRequestUrl(real), /^https:\/\/bitbucket\.org\//);
    // The work item description shows the PR as plain text instead of a dead link.
    const description = JSON.stringify(migrationDescription(sample, sample.teams[0]));
    assert.doesNotMatch(description, /"href":null/);
    assert.match(description, /PR #2/);
  });
});

describe('demo actions', () => {
  test('the full story: set up, then open PR, then work items, then acknowledge, then passed, then merge, then reset', async () => {
    const real = demoRegistry();
    const { demo, stores, kv, jiraSite, advance } = setUpDemo({ registry: real });

    // 1. Set up in the chosen space.
    assert.deepEqual(await demo.setUp(SPACE, ADMIN), { ok: true, space: SPACE });
    const status = await demo.status();
    assert.equal(status.space, SPACE);
    assert.equal(status.sampleContract, SAMPLE_CONTRACT);
    assert.equal(status.edits.length, SAMPLE_EDITS.length);
    assert.ok(status.edits.every((e) => typeof e.contract === 'string'));
    assert.deepEqual(status.pullRequests, []);

    // 2. Preview: nothing is created.
    const preview = await demo.preview(edited('remove-refund-reason'));
    assert.equal(preview.ok, true);
    assert.deepEqual(preview.affectedTeams.map((t) => t.team).sort(), ['Checkout (sample)', 'Ledger (sample)']);
    assert.equal(jiraSite.issues.size, 0);

    // 3. Open the sample PR: real work items, blocked.
    const opened = await demo.openPullRequest(edited('remove-refund-reason'), '  Stop returning the refund reason ');
    assert.equal(opened.ok, true);
    assert.equal(opened.verdict, 'blocked');
    assert.equal(opened.pullRequest.id, 1);
    assert.equal(opened.pullRequest.title, 'Stop returning the refund reason');
    assert.equal(opened.pullRequest.teams.length, 2);
    assert.ok(opened.pullRequest.teams.every((t) => /^KAN-\d+$/.test(t.workItem) && !t.acknowledged));
    assert.match(opened.pullRequest.providerWorkItem, /^KAN-\d+$/);
    assert.equal(jiraSite.issues.size, 3, 'provider + two migration work items');
    for (const issue of jiraSite.issues.values()) assert.equal(issue.project ?? issue.key.split('-')[0], SPACE);

    // 4. The admin acknowledges both teams (as the panel would).
    let record = await stores.getRecord(SAMPLE_REPOSITORY_UUID, 1);
    for (const consumerId of SAMPLE_CONSUMER_IDS) {
      const result = acknowledge(record, consumerId, ADMIN, new Date('2026-12-11T09:05:00Z'));
      assert.ok(result.record, `acknowledge ${consumerId}`);
      record = result.record;
    }
    await stores.saveRecord(record);
    const afterAck = (await demo.status()).pullRequests[0];
    assert.equal(afterAck.verdict, 'passed');
    assert.ok(afterAck.teams.every((t) => t.acknowledged));

    // 5. Merge it: the record is closed and the provider work item gets the outcome comment.
    advance(60_000);
    const merged = await demo.closePullRequest(1, 'merged');
    assert.equal(merged.ok, true);
    assert.equal(merged.pullRequest.state, 'merged');
    const provider = jiraSite.issues.get(opened.pullRequest.providerWorkItem);
    assert.equal(provider.comments.length, 1);
    assert.equal((await demo.closePullRequest(1, 'merged')).ok, false, 'already merged');

    // 6. Reset: sample gone, real registry exactly as before, work items kept.
    const reset = await demo.reset(ADMIN);
    assert.equal(reset.removedPullRequests, 1);
    assert.equal(reset.workItemsKept.length, 3);
    assert.deepEqual(await stores.getRegistry(), real);
    assert.equal(await stores.getRecord(SAMPLE_REPOSITORY_UUID, 1), null);
    assert.ok(![...kv.data.keys()].some((key) => key.startsWith('issue:')), 'work item links removed');
    assert.equal(jiraSite.issues.size, 3, 'work items are never deleted');
    assert.deepEqual((await demo.status()).pullRequests, []);
  });

  test('each sample PR gets the next number, and different edits affect different teams', async () => {
    const { demo } = setUpDemo();
    await demo.setUp(SPACE, ADMIN);
    const first = await demo.openPullRequest(edited('require-customer-id'), 'Require customerId');
    const second = await demo.openPullRequest(edited('remove-get-refund'), 'Retire get refund');
    assert.equal(first.pullRequest.id, 1);
    assert.equal(second.pullRequest.id, 2);
    assert.deepEqual(first.pullRequest.teams.map((t) => t.team), ['Checkout (sample)']);
    assert.deepEqual(second.pullRequest.teams.map((t) => t.team), ['Ledger (sample)']);
    assert.deepEqual((await demo.status()).pullRequests.map((p) => p.id), [2, 1], 'newest first');
  });

  test('a hand-written edit runs through the engine too', async () => {
    const { demo } = setUpDemo();
    await demo.setUp(SPACE, ADMIN);
    // Make the paymentId of GET /payments/{paymentId} a number: a type change.
    const contract = SAMPLE_CONTRACT.replace(
      `      parameters:
        - name: paymentId
          in: path
          required: true
          schema:
            type: string`,
      `      parameters:
        - name: paymentId
          in: path
          required: true
          schema:
            type: integer`,
    );
    assert.notEqual(contract, SAMPLE_CONTRACT);
    const opened = await demo.openPullRequest(contract, 'Numeric payment ids');
    assert.equal(opened.verdict, 'blocked');
    assert.deepEqual(opened.pullRequest.teams.map((t) => t.team).sort(), ['Checkout (sample)', 'Ledger (sample)']);
  });

  test('a safe change passes without creating anything, like Bitbucket', async () => {
    const { demo, jiraSite, stores } = setUpDemo();
    await demo.setUp(SPACE, ADMIN);
    const result = await demo.openPullRequest(edited('add-optional-field'), 'Add receipt URL');
    assert.equal(result.ok, true);
    assert.equal(result.verdict, 'passed');
    assert.equal(result.pullRequest, null);
    assert.equal(jiraSite.issues.size, 0);
    assert.equal((await stores.listRecords()).length, 0);
  });

  test('declining posts "nothing to migrate" on each team work item', async () => {
    const { demo, jiraSite } = setUpDemo();
    await demo.setUp(SPACE, ADMIN);
    const opened = await demo.openPullRequest(edited('remove-refund-reason'), 'x');
    const declined = await demo.closePullRequest(opened.pullRequest.id, 'declined');
    assert.equal(declined.pullRequest.state, 'declined');
    for (const team of opened.pullRequest.teams) assert.equal(jiraSite.issues.get(team.workItem).comments.length, 1);
  });

  test('merging before acknowledgement records which teams were skipped', async () => {
    const { demo } = setUpDemo();
    await demo.setUp(SPACE, ADMIN);
    const opened = await demo.openPullRequest(edited('require-customer-id'), 'x');
    const merged = await demo.closePullRequest(opened.pullRequest.id, 'merged');
    assert.deepEqual(merged.pullRequest.mergedBeforeAcknowledgement, ['Checkout (sample)']);
  });

  describe('refuses, with a message the admin can act on', () => {
    test('a space the admin cannot create work items in', async () => {
      const { demo, stores } = setUpDemo();
      const result = await demo.setUp('SECRET', ADMIN);
      assert.equal(result.ok, false);
      assert.match(result.errors[0], /can't create work items in space SECRET/);
      assert.equal(sampleSpace(await stores.getRegistry()), null);
    });

    test('a missing or malformed space key', async () => {
      const { demo } = setUpDemo();
      for (const key of [undefined, '', 'kan', 'K', '<script>']) {
        assert.equal((await demo.setUp(key, ADMIN)).ok, false, String(key));
      }
    });

    test('previewing or opening before the sample is set up', async () => {
      const { demo } = setUpDemo();
      assert.match((await demo.preview(SAMPLE_CONTRACT)).errors[0], /Add the sample data first/);
      assert.match((await demo.openPullRequest(SAMPLE_CONTRACT, 'x')).errors[0], /Add the sample data first/);
    });

    test('an empty, oversized or unreadable contract', async () => {
      const { demo, jiraSite } = setUpDemo();
      await demo.setUp(SPACE, ADMIN);
      assert.match((await demo.openPullRequest('   ', 'x')).errors[0], /empty/);
      assert.match((await demo.openPullRequest('a'.repeat(MAX_CONTRACT_CHARS + 1), 'x')).errors[0], /too long/);
      assert.match((await demo.openPullRequest('openapi: [unclosed', 'x')).errors[0], /could not be read/);
      assert.equal((await demo.preview('openapi: [unclosed')).ok, false);
      assert.equal(jiraSite.issues.size, 0);
    });

    test('closing a PR that does not exist, or with a bad state', async () => {
      const { demo } = setUpDemo();
      await demo.setUp(SPACE, ADMIN);
      assert.equal((await demo.closePullRequest(99, 'merged')).ok, false);
      assert.equal((await demo.closePullRequest('1', 'merged')).ok, false);
      assert.equal((await demo.closePullRequest(1, 'deleted')).ok, false);
    });
  });

  test('after a reset, sample PR numbers keep counting, so old work items are never reused', async () => {
    const { demo, jiraSite } = setUpDemo();
    await demo.setUp(SPACE, ADMIN);
    const first = await demo.openPullRequest(edited('remove-get-refund'), 'Retire get refund');
    await demo.reset(ADMIN);
    await demo.setUp(SPACE, ADMIN);
    const second = await demo.openPullRequest(edited('require-customer-id'), 'Require customerId');
    assert.equal(first.pullRequest.id, 1);
    assert.equal(second.pullRequest.id, 2, 'number 1 is not reused');
    assert.notEqual(second.pullRequest.providerWorkItem, first.pullRequest.providerWorkItem, 'a fresh API change work item');
    assert.equal(jiraSite.issues.get(second.pullRequest.providerWorkItem).summary.includes('Require customerId'), true);
  });

  test('a reset keeps the numbering even for sample PRs made before the counter existed', async () => {
    const { demo, stores, kv } = setUpDemo();
    await demo.setUp(SPACE, ADMIN);
    await demo.openPullRequest(edited('remove-get-refund'), 'Old sample PR');
    kv.data.delete('sample:last-pull-request'); // as on a site upgraded from the first version
    await demo.reset(ADMIN);
    await demo.setUp(SPACE, ADMIN);
    const next = await demo.openPullRequest(edited('require-customer-id'), 'New sample PR');
    assert.equal(next.pullRequest.id, 2);
    assert.equal(await stores.getLastSamplePullRequest(), 2);
  });

  test('reset with nothing to reset is harmless', async () => {
    const real = demoRegistry();
    const { demo, stores } = setUpDemo({ registry: real });
    assert.deepEqual(await demo.reset(ADMIN), { ok: true, removedPullRequests: 0, workItemsKept: [] });
    assert.deepEqual(await stores.getRegistry(), real);
  });

  test('real pull request records are never listed, closed or removed by the demo', async () => {
    const { demo, stores } = setUpDemo({ registry: demoRegistry() });
    const real = demoRecord();
    await stores.saveRecord(real);
    await demo.setUp(SPACE, ADMIN);
    assert.deepEqual((await demo.status()).pullRequests, []);
    assert.equal((await demo.closePullRequest(real.pullRequestId, 'merged')).ok, false);
    await demo.reset(ADMIN);
    assert.deepEqual(await stores.getRecord(real.repository, real.pullRequestId), real);
  });
});

describe('listing spaces for the sample (jira-api listProjects)', () => {
  test('asks only for spaces the caller can create work items in, and keeps clean entries', async () => {
    const seen = [];
    const jira = createJiraApi(async (path, init) => {
      seen.push({ path, method: init.method });
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            values: [
              { key: 'KAN', name: 'Kanban space' },
              { key: 'bad key', name: 'Broken' },
              { key: 'OPS', name: 42 },
              { name: 'No key' },
              { key: 'TEAM', name: 'Team space' },
            ],
          }),
      };
    });
    assert.deepEqual(await jira.listProjects(), [
      { key: 'KAN', name: 'Kanban space' },
      { key: 'TEAM', name: 'Team space' },
    ]);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].method, 'GET');
    assert.match(seen[0].path, /^\/rest\/api\/3\/project\/search\?/);
    assert.match(seen[0].path, /action=create/);
    assert.match(seen[0].path, /typeKey=software%2Cbusiness/);
  });
});
