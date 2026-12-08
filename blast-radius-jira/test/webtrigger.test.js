/**
 * Tests for storage, signature checking and the web trigger handler.
 * Run with:  npm test
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { createStores, StorageError, REGISTRY_KEY, MAX_VALUE_BYTES } from '../src/storage/stores.js';
import { sign, verifySignature, getHeader, MAX_AGE_SECONDS } from '../src/webtrigger/signature.js';
import { createIngestHandler } from '../src/webtrigger/handle-ingest.js';
import { recordKey, acknowledge } from '../src/domain/pr-record.js';
import { createJiraApi } from '../src/jira/jira-api.js';
import { createWorkItemSync } from '../src/work-items/sync-work-items.js';
import { createMemoryKv } from './helpers/memory-kv.js';
import { createFakeJira } from './helpers/fake-jira.js';
import { demoRegistry, demoPayload, REPOSITORY_UUID, CHECKOUT_OWNER } from './helpers/demo.js';

const SECRET = 'test-secret';
const NOW = new Date('2026-12-04T10:00:00Z');
const NOW_SECONDS = Math.floor(NOW.getTime() / 1000);

/** A signed web trigger event, shaped like Forge's (header values are arrays). */
function signedEvent(payload, { secret = SECRET, timestamp = String(NOW_SECONDS), body } = {}) {
  const raw = body ?? JSON.stringify(payload);
  return {
    body: raw,
    headers: {
      'content-type': ['application/json'],
      'x-blast-timestamp': [timestamp],
      'x-blast-signature': [sign(raw, timestamp, secret)],
    },
  };
}

function memoryLogger() {
  const lines = [];
  const at = (level) => (event, fields = {}) => lines.push(JSON.stringify({ level, event, ...fields }));
  return { logger: { info: at('info'), warn: at('warn'), error: at('error') }, lines };
}

/** A handler over in-memory storage, with the demo registry saved unless told otherwise. */
function setup({ registry = demoRegistry(), secret = SECRET, kv, syncWorkItems = null } = {}) {
  const store = kv ?? createMemoryKv(registry ? { [REGISTRY_KEY]: registry } : {});
  const { logger, lines } = memoryLogger();
  const handler = createIngestHandler({ secret, stores: createStores(store), now: () => NOW, logger, syncWorkItems });
  return { handler, kv: store, lines };
}

/** Work item creation against a fake Jira. */
function fakeJiraSync(options = {}) {
  const fake = createFakeJira(options);
  const sync = createWorkItemSync({ jira: createJiraApi(fake.request), logger: memoryLogger().logger });
  return { fake, sync };
}

const parse = (response) => ({ status: response.statusCode, body: JSON.parse(response.body) });
/** The decision part of a reply (the per-team details are tested in pr-record.test.js). */
const core = ({ verdict, message, affectedTeams }) => ({ verdict, message, affectedTeams });

describe('signature', () => {
  test('matches the Bitbucket app\'s known test value (cross-checked with OpenSSL)', () => {
    assert.equal(sign('{"hello":"world"}', '1765000000', 'test-secret'), '6c738ae39e9d3e7af743550eabda1766cda8ef839ec7d906325fe1b235f5f8cf');
  });

  test('accepts a fresh, correct signature', () => {
    const body = '{}';
    const timestamp = String(NOW_SECONDS);
    assert.equal(verifySignature({ body, timestamp, signature: sign(body, timestamp, SECRET), secret: SECRET, nowSeconds: NOW_SECONDS }), 'ok');
  });

  test('rejects old, future, missing or malformed timestamps', () => {
    const body = '{}';
    for (const timestamp of [String(NOW_SECONDS - MAX_AGE_SECONDS - 1), String(NOW_SECONDS + MAX_AGE_SECONDS + 1), undefined, '', 'abc', '1e9']) {
      const signature = sign(body, String(timestamp), SECRET);
      assert.equal(verifySignature({ body, timestamp, signature, secret: SECRET, nowSeconds: NOW_SECONDS }), 'stale_or_missing_timestamp', String(timestamp));
    }
  });

  test('rejects wrong secret, changed body, or malformed signature', () => {
    const timestamp = String(NOW_SECONDS);
    const good = sign('{}', timestamp, SECRET);
    const cases = [
      { body: '{}', signature: sign('{}', timestamp, 'wrong') },
      { body: '{ }', signature: good },
      { body: '{}', signature: undefined },
      { body: '{}', signature: 'zz' },
      { body: '{}', signature: good.slice(0, 63) },
    ];
    for (const { body, signature } of cases) {
      assert.equal(verifySignature({ body, timestamp, signature, secret: SECRET, nowSeconds: NOW_SECONDS }), 'bad_signature');
    }
  });

  test('reads headers given as arrays or strings', () => {
    assert.equal(getHeader({ headers: { a: ['1', '2'] } }, 'a'), '1');
    assert.equal(getHeader({ headers: { a: 'x' } }, 'a'), 'x');
    assert.equal(getHeader({}, 'a'), undefined);
  });
});

describe('stores', () => {
  test('no registry yet means an empty registry', async () => {
    assert.deepEqual(await createStores(createMemoryKv()).getRegistry(), { apis: [], consumers: [] });
  });

  test('saves and loads the registry', async () => {
    const stores = createStores(createMemoryKv());
    await stores.saveRegistry(demoRegistry());
    assert.deepEqual(await stores.getRegistry(), demoRegistry());
  });

  test('damaged stored data fails clearly', async () => {
    await assert.rejects(createStores(createMemoryKv({ [REGISTRY_KEY]: { apis: 'x' } })).getRegistry(), StorageError);
    const kv = createMemoryKv({ [recordKey(REPOSITORY_UUID, 2)]: { nonsense: true } });
    await assert.rejects(createStores(kv).getRecord(REPOSITORY_UUID, 2), StorageError);
  });

  test('refuses values that are too large', async () => {
    const huge = { apis: [], consumers: [], padding: 'x'.repeat(MAX_VALUE_BYTES) };
    await assert.rejects(createStores(createMemoryKv()).saveRegistry(huge), (error) => error instanceof StorageError && error.reason === 'too_large');
  });
});

describe('web trigger', () => {
  test('demo PR: replies blocked with the real affected teams, and saves the record', async () => {
    const { handler, kv } = setup();
    const response = parse(await handler(signedEvent(demoPayload())));

    assert.equal(response.status, 200);
    assert.deepEqual(core(response.body), {
      verdict: 'blocked',
      message: 'Waiting for acknowledgement from Checkout, Ledger.',
      affectedTeams: ['Checkout', 'Ledger'],
    });

    const saved = kv.data.get(recordKey(REPOSITORY_UUID, 2));
    assert.equal(saved.teams.length, 2);
    assert.equal(saved.providerProject, 'PAY');
  });

  test('a second push updates the same record instead of starting over', async () => {
    const { handler, kv } = setup();
    await handler(signedEvent(demoPayload()));
    await handler(signedEvent(demoPayload({ sourceCommit: 'bbbbbbbbbbbb' })));

    const saved = kv.data.get(recordKey(REPOSITORY_UUID, 2));
    assert.equal(saved.sourceCommit, 'bbbbbbbbbbbb');
    assert.equal(saved.history.filter((h) => h.event === 'pr_checked').length, 2);
    assert.equal(saved.history.filter((h) => h.event === 'team_affected').length, 2, 'teams reported once, not twice');
  });

  test('no registry yet: passes and asks to register the contract', async () => {
    const { handler } = setup({ registry: null });
    const { status, body } = parse(await handler(signedEvent(demoPayload())));
    assert.equal(status, 200);
    assert.equal(body.verdict, 'passed');
    assert.match(body.message, /Not registered in Blast Radius: openapi\.yaml/);
  });

  test('rejects bad signatures, without touching storage', async () => {
    const { handler, kv } = setup();
    const before = kv.data.size;
    const response = parse(await handler(signedEvent(demoPayload(), { secret: 'wrong' })));
    assert.deepEqual(response, { status: 401, body: { error: 'bad_signature' } });
    assert.equal(kv.data.size, before);
  });

  test('rejects stale requests', async () => {
    const { handler } = setup();
    const response = parse(await handler(signedEvent(demoPayload(), { timestamp: String(NOW_SECONDS - 3600) })));
    assert.deepEqual(response, { status: 401, body: { error: 'stale_or_missing_timestamp' } });
  });

  test('rejects invalid JSON and invalid payloads, logging why', async () => {
    const { handler, lines } = setup();
    assert.deepEqual(parse(await handler(signedEvent(null, { body: 'not json' }))), { status: 400, body: { error: 'invalid_json' } });
    assert.deepEqual(parse(await handler(signedEvent(demoPayload({ schemaVersion: 9 })))), { status: 400, body: { error: 'invalid_payload' } });
    assert.ok(lines.some((line) => line.includes('schemaVersion must be 1')));
  });

  test('not configured: 500, without processing anything', async () => {
    const { handler } = setup({ secret: '' }); // (undefined would fall back to the default secret)
    assert.deepEqual(parse(await handler(signedEvent(demoPayload()))), { status: 500, body: { error: 'server_not_configured' } });
  });

  test('storage failure: 500 without details, details only in logs, never the secret', async () => {
    const broken = { get: async () => { throw new Error('storage down'); }, set: async () => {} };
    const { handler, lines } = setup({ kv: broken });
    assert.deepEqual(parse(await handler(signedEvent(demoPayload()))), { status: 500, body: { error: 'internal_error' } });
    const logs = lines.join('\n');
    assert.ok(logs.includes('storage down'));
    assert.ok(!logs.includes(SECRET));
  });
});

describe('web trigger with work items (step 3c)', () => {
  test('creates the work items and names them in the PR message', async () => {
    const { fake, sync } = fakeJiraSync();
    const { handler, kv } = setup({ syncWorkItems: sync });
    const { status, body } = parse(await handler(signedEvent(demoPayload())));

    assert.equal(status, 200);
    assert.equal(body.verdict, 'blocked');
    assert.equal(body.message, 'Waiting for acknowledgement from Checkout (CHK-1), Ledger (LED-1). Details in PAY-1.');
    assert.equal(fake.issues.size, 3);

    const saved = kv.data.get(recordKey(REPOSITORY_UUID, 2));
    assert.equal(saved.providerIssueKey, 'PAY-1');
    assert.deepEqual(saved.teams.map((t) => t.issueKey), ['CHK-1', 'LED-1']);
  });

  test('a rerun does not touch Jira again once the work items exist', async () => {
    const { fake, sync } = fakeJiraSync();
    const { handler } = setup({ syncWorkItems: sync });
    await handler(signedEvent(demoPayload()));
    const callsAfterFirst = fake.calls.length;
    await handler(signedEvent(demoPayload({ sourceCommit: 'bbbbbbbbbbbb' })));
    assert.equal(fake.calls.length, callsAfterFirst);
  });

  test('Jira down: still replies blocked (never passes a breaking PR), and retries next time', async () => {
    let down = true;
    const { fake, sync } = fakeJiraSync({ fail: () => (down ? 503 : null) });
    const { handler } = setup({ syncWorkItems: sync });

    const first = parse(await handler(signedEvent(demoPayload())));
    assert.equal(first.status, 200);
    assert.deepEqual(core(first.body), {
      verdict: 'blocked',
      message: 'Waiting for acknowledgement from Checkout, Ledger.',
      affectedTeams: ['Checkout', 'Ledger'],
    });

    down = false;
    const second = parse(await handler(signedEvent(demoPayload())));
    assert.match(second.body.message, /Checkout \(CHK-1\), Ledger \(LED-1\)\. Details in PAY-1\.$/);
    assert.equal(fake.issues.size, 3);
  });

  test('an acknowledgement saved while work items were being created is kept', async () => {
    const kv = createMemoryKv({ [REGISTRY_KEY]: demoRegistry() });
    const stores = createStores(kv);
    const { sync } = fakeJiraSync();
    // While "Jira" works, the Checkout owner acknowledges (in another invocation).
    const slowSync = async (record) => {
      const stored = await stores.getRecord(record.repository, record.pullRequestId);
      await stores.saveRecord(acknowledge(stored, 'checkout', CHECKOUT_OWNER, NOW).record);
      return sync(record);
    };
    const { handler } = setup({ kv, syncWorkItems: slowSync });
    const { body } = parse(await handler(signedEvent(demoPayload())));

    assert.equal(body.message, 'Waiting for acknowledgement from Ledger (LED-1). Details in PAY-1.');
    const saved = kv.data.get(recordKey(REPOSITORY_UUID, 2));
    assert.equal(saved.teams.find((t) => t.consumerId === 'checkout').acknowledgement.accountId, CHECKOUT_OWNER);
    assert.equal(saved.teams.find((t) => t.consumerId === 'checkout').issueKey, 'CHK-1');
  });

  test('a crash while saving work item keys is logged, and the verdict is still sent', async () => {
    const { sync } = fakeJiraSync();
    const throwingSync = async (record) => {
      await sync(record);
      throw new Error('boom');
    };
    const { handler, lines } = setup({ syncWorkItems: throwingSync });
    const { status, body } = parse(await handler(signedEvent(demoPayload())));
    assert.equal(status, 200);
    assert.equal(body.verdict, 'blocked');
    assert.ok(lines.some((line) => line.includes('workitems.save_failed') && line.includes('boom')));
  });
});
