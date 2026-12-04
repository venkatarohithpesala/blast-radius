/**
 * Unit tests for the Bitbucket API client.
 * Run with:  npm test
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { createBitbucketClient, toApiPath, BitbucketApiError } from '../src/bitbucket/bitbucket-client.js';
import { createFakeBitbucket, WORKSPACE, REPOSITORY } from './helpers/fake-bitbucket.js';

const ref = { workspace: WORKSPACE, repository: REPOSITORY };

describe('getPullRequest', () => {
  test('reads commits and branch, with UUIDs safely encoded in the path', async () => {
    const fake = createFakeBitbucket({ commits: {} });
    const pr = await createBitbucketClient(fake.request).getPullRequest(ref, 7);

    assert.deepEqual(pr, {
      id: 7,
      title: 'Remove refund reason',
      sourceCommit: 'head111',
      destinationCommit: 'main222',
      destinationBranch: 'main',
      sourceBranch: 'remove-refund-reason',
      repositoryName: 'vr-codegeist/payments-api',
    });
    assert.match(fake.calls[0], /^\/2\.0\/repositories\/%7B7bff2d2a-[^/]+%7D\/%7Be6c572ff-[^/]+%7D\/pullrequests\/7$/);
  });

  test('fails clearly when Bitbucket refuses', async () => {
    const fake = createFakeBitbucket({ commits: {}, failures: { '/pullrequests/': 403 } });
    await assert.rejects(
      createBitbucketClient(fake.request).getPullRequest(ref, 1),
      (error) => error instanceof BitbucketApiError && error.status === 403,
    );
  });

  test('fails when the reply has no commits', async () => {
    const request = async () => ({ ok: true, status: 200, text: async () => '{"id":1}' });
    await assert.rejects(createBitbucketClient(request).getPullRequest(ref, 1), BitbucketApiError);
  });

  test('fails when the reply has no repository name', async () => {
    const reply = { id: 1, source: { commit: { hash: 'a' } }, destination: { commit: { hash: 'b' } } };
    const request = async () => ({ ok: true, status: 200, text: async () => JSON.stringify(reply) });
    await assert.rejects(createBitbucketClient(request).getPullRequest(ref, 1), /no repository name/);
  });

  test('fails on invalid JSON', async () => {
    const request = async () => ({ ok: true, status: 200, text: async () => '<html>' });
    await assert.rejects(createBitbucketClient(request).getPullRequest(ref, 1), /invalid JSON/);
  });
});

describe('getMergeBase', () => {
  test('returns the merge base hash', async () => {
    const fake = createFakeBitbucket({ commits: {}, mergeBase: 'abc123' });
    assert.equal(await createBitbucketClient(fake.request).getMergeBase(ref, 'a', 'b'), 'abc123');
    assert.match(fake.calls[0], /\/merge-base\/a\.\.b$/);
  });
});

describe('listChangedFiles', () => {
  test('follows pagination and normalises entries', async () => {
    const fake = createFakeBitbucket({
      commits: {},
      pageSize: 2,
      diffstat: [
        { status: 'modified', old: 'openapi.yaml', new: 'openapi.yaml' },
        { status: 'added', new: 'src/new.js' },
        { status: 'removed', old: 'old.txt' },
        { status: 'renamed', old: 'a/openapi.yaml', new: 'b/openapi.yaml' },
      ],
    });
    const files = await createBitbucketClient(fake.request).listChangedFiles(ref, 'head', 'base');

    assert.deepEqual(files, [
      { status: 'modified', paths: ['openapi.yaml'] },
      { status: 'added', paths: ['src/new.js'] },
      { status: 'removed', paths: ['old.txt'] },
      { status: 'renamed', paths: ['a/openapi.yaml', 'b/openapi.yaml'] },
    ]);
    assert.equal(fake.calls.length, 2, 'two pages fetched');
  });

  test('refuses a next-page link to another host', async () => {
    const request = async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ values: [], next: 'https://evil.example/2.0/x' }),
    });
    await assert.rejects(createBitbucketClient(request).listChangedFiles(ref, 'a', 'b'), /unexpected address/);
  });

  test('stops after too many pages', async () => {
    const request = async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ values: [], next: 'https://api.bitbucket.org/2.0/repositories/x/y/diffstat/a..b?page=2' }),
    });
    await assert.rejects(createBitbucketClient(request).listChangedFiles(ref, 'a', 'b'), /too large/);
  });
});

describe('getFileAt', () => {
  test('returns file text, encoding each path segment', async () => {
    const fake = createFakeBitbucket({ commits: { c1: { 'api/v1/open api.yaml': 'openapi: 3.0.3' } } });
    const text = await createBitbucketClient(fake.request).getFileAt(ref, 'c1', 'api/v1/open api.yaml');

    assert.equal(text, 'openapi: 3.0.3');
    assert.match(fake.calls[0], /\/src\/c1\/api\/v1\/open%20api\.yaml$/);
  });

  test('returns null when the file does not exist at that commit', async () => {
    const fake = createFakeBitbucket({ commits: { c1: {} } });
    assert.equal(await createBitbucketClient(fake.request).getFileAt(ref, 'c1', 'openapi.yaml'), null);
  });

  test('throws on other errors', async () => {
    const fake = createFakeBitbucket({ commits: {}, failures: { '/src/': 500 } });
    await assert.rejects(
      createBitbucketClient(fake.request).getFileAt(ref, 'c1', 'openapi.yaml'),
      (error) => error instanceof BitbucketApiError && error.status === 500,
    );
  });
});

describe('toApiPath', () => {
  test('keeps path and query of Bitbucket API links', () => {
    assert.equal(
      toApiPath('https://api.bitbucket.org/2.0/repositories/w/r/diffstat/a..b?page=2'),
      '/2.0/repositories/w/r/diffstat/a..b?page=2',
    );
  });

  test('rejects anything else', () => {
    for (const url of [
      'http://api.bitbucket.org/2.0/x',
      'https://api.bitbucket.org.evil.example/2.0/x',
      'https://api.bitbucket.org/1.0/x',
      'not a url',
    ]) {
      assert.throws(() => toApiPath(url), BitbucketApiError, url);
    }
  });
});
