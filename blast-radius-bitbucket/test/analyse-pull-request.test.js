/**
 * Tests for analysing a whole pull request, using the real Bitbucket client
 * against the in-memory fake Bitbucket.
 * Run with:  npm test
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { analysePullRequest, MAX_CONTRACT_FILES } from '../src/analyse-pull-request.js';
import { createBitbucketClient } from '../src/bitbucket/bitbucket-client.js';
import { createFakeBitbucket, WORKSPACE, REPOSITORY } from './helpers/fake-bitbucket.js';

const ref = { workspace: WORKSPACE, repository: REPOSITORY };
const fixture = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const BEFORE = fixture('payments-before.yaml');
const AFTER = fixture('payments-after.yaml');

/** Run the analysis against a fake repository. */
async function analyse(options) {
  const fake = createFakeBitbucket(options);
  const analysis = await analysePullRequest(createBitbucketClient(fake.request), ref, 1);
  return { analysis, calls: fake.calls };
}

describe('analysePullRequest', () => {
  test('demo PR: finds the 4 breaking changes and tags them with the file', async () => {
    const { analysis } = await analyse({
      commits: { base000: { 'openapi.yaml': BEFORE }, head111: { 'openapi.yaml': AFTER } },
      diffstat: [{ status: 'modified', old: 'openapi.yaml', new: 'openapi.yaml' }],
    });

    assert.deepEqual(analysis.contracts, [{ file: 'openapi.yaml', status: 'modified', breakingChangeCount: 4 }]);
    assert.equal(analysis.breakingChanges.length, 4);
    assert.ok(analysis.breakingChanges.every((change) => change.contractFile === 'openapi.yaml'));
    assert.deepEqual(analysis.problems, []);
  });

  test('compares against the merge base, not the latest main', async () => {
    const { analysis, calls } = await analyse({
      // main222 (latest main) already has the change; base000 is where the branch split off.
      commits: {
        base000: { 'openapi.yaml': BEFORE },
        main222: { 'openapi.yaml': AFTER },
        head111: { 'openapi.yaml': AFTER },
      },
      diffstat: [{ status: 'modified', old: 'openapi.yaml', new: 'openapi.yaml' }],
    });

    assert.equal(analysis.mergeBase, 'base000');
    assert.equal(analysis.breakingChanges.length, 4);
    assert.ok(calls.some((path) => path.includes('/src/base000/openapi.yaml')));
    assert.ok(!calls.some((path) => path.includes('/src/main222/')));
  });

  test('ignores PRs that touch no contract files', async () => {
    const { analysis, calls } = await analyse({
      commits: {},
      diffstat: [{ status: 'modified', old: 'README.md', new: 'README.md' }],
    });
    assert.deepEqual(analysis.contracts, []);
    assert.deepEqual(analysis.breakingChanges, []);
    assert.ok(!calls.some((path) => path.includes('/src/')), 'no files downloaded');
  });

  test('a new contract file is not breaking', async () => {
    const { analysis } = await analyse({
      commits: { base000: {}, head111: { 'openapi.yaml': AFTER } },
      diffstat: [{ status: 'added', new: 'openapi.yaml' }],
    });
    assert.deepEqual(analysis.contracts, [{ file: 'openapi.yaml', status: 'added', breakingChangeCount: 0 }]);
  });

  test('a deleted contract removes every operation', async () => {
    const { analysis } = await analyse({
      commits: { base000: { 'openapi.yaml': BEFORE }, head111: {} },
      diffstat: [{ status: 'removed', old: 'openapi.yaml' }],
    });
    assert.equal(analysis.contracts[0].status, 'removed');
    assert.equal(analysis.breakingChanges.length, 7);
    assert.ok(analysis.breakingChanges.every((change) => change.kind === 'operation_removed'));
  });

  test('a moved contract with the same content is not breaking', async () => {
    const { analysis } = await analyse({
      commits: { base000: { 'openapi.yaml': BEFORE }, head111: { 'api/openapi.yaml': BEFORE } },
      diffstat: [{ status: 'renamed', old: 'openapi.yaml', new: 'api/openapi.yaml' }],
    });
    assert.deepEqual(analysis.contracts, [{ file: 'api/openapi.yaml', status: 'modified', breakingChangeCount: 0 }]);
  });

  test('works even if Bitbucket lists the rename the other way round', async () => {
    const { analysis } = await analyse({
      commits: { base000: { 'openapi.yaml': BEFORE }, head111: { 'api/openapi.yaml': AFTER } },
      diffstat: [{ status: 'renamed', old: 'api/openapi.yaml', new: 'openapi.yaml' }],
    });
    assert.equal(analysis.contracts[0].file, 'api/openapi.yaml');
    assert.equal(analysis.breakingChanges.length, 4);
  });

  test('an unreadable new contract is a problem (the check must not pass)', async () => {
    const { analysis } = await analyse({
      commits: { base000: { 'openapi.yaml': BEFORE }, head111: { 'openapi.yaml': 'openapi: [broken' } },
      diffstat: [{ status: 'modified', old: 'openapi.yaml', new: 'openapi.yaml' }],
    });
    assert.equal(analysis.problems.length, 1);
    assert.match(analysis.problems[0], /^openapi\.yaml can't be read/);
  });

  test('an unreadable old contract is only a note', async () => {
    const { analysis } = await analyse({
      commits: { base000: { 'openapi.yaml': 'openapi: [broken' }, head111: { 'openapi.yaml': AFTER } },
      diffstat: [{ status: 'modified', old: 'openapi.yaml', new: 'openapi.yaml' }],
    });
    assert.deepEqual(analysis.problems, []);
    assert.equal(analysis.notes.length, 1);
    assert.match(analysis.notes[0], /previous version can't be read/);
  });

  test('Swagger 2.0 files are skipped with a note', async () => {
    const swagger = 'swagger: "2.0"\npaths: {}\n';
    const { analysis } = await analyse({
      commits: { base000: { 'swagger.yaml': swagger }, head111: { 'swagger.yaml': swagger } },
      diffstat: [{ status: 'modified', old: 'swagger.yaml', new: 'swagger.yaml' }],
    });
    assert.deepEqual(analysis.problems, []);
    assert.match(analysis.notes[0], /Swagger 2\.0 is not supported/);
  });

  test('too many contract files is refused', async () => {
    const diffstat = Array.from({ length: MAX_CONTRACT_FILES + 1 }, (_, i) => ({
      status: 'added',
      new: `svc${i}/openapi.yaml`,
    }));
    const { analysis, calls } = await analyse({ commits: {}, diffstat });
    assert.match(analysis.problems[0], /checks at most 10/);
    assert.ok(!calls.some((path) => path.includes('/src/')), 'no files downloaded');
  });
});
