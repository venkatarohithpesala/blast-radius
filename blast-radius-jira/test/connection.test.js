/**
 * Tests for pairing a Bitbucket workspace with this Jira site
 * (src/connection/connection.js) and for how the web trigger uses it.
 * Run with:  npm test
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { createConnection, formatConnectionCode, CODE_PREFIX, SECRET_KEY, LAST_MESSAGE_KEY } from '../src/connection/connection.js';
import { createIngestHandler, CONNECTION_TEST_TYPE } from '../src/webtrigger/handle-ingest.js';
import { createStores, REGISTRY_KEY } from '../src/storage/stores.js';
import { sign } from '../src/webtrigger/signature.js';
import { createMemoryKv } from './helpers/memory-kv.js';
import { demoRegistry, demoPayload } from './helpers/demo.js';
import { withSample } from '../src/demo/sample-data.js';

const NOW = new Date('2026-12-09T10:00:00Z');
const NOW_SECONDS = String(Math.floor(NOW.getTime() / 1000));
const TRIGGER_URL = 'https://0b1c2d3e-0000-4000-8000-000000000001.webtrigger.atlassian.app/public/AbCdEf123';

/** Deterministic "random" secrets: secret-A…, secret-B…, each 43+ characters. */
function secrets() {
  let n = 0;
  return () => `${String.fromCharCode(65 + n++)}`.repeat(43);
}

function setup({ fallbackSecret, kv = createMemoryKv({ [REGISTRY_KEY]: demoRegistry() }) } = {}) {
  const connection = createConnection({
    kvs: kv,
    getTriggerUrl: async () => TRIGGER_URL,
    randomSecret: secrets(),
    now: () => NOW,
    fallbackSecret,
  });
  return { connection, kv };
}

/** Decode a code the way the Bitbucket app does (its tests cover the checks). */
function decode(code) {
  assert.ok(code.startsWith(CODE_PREFIX));
  return JSON.parse(Buffer.from(code.slice(CODE_PREFIX.length), 'base64url').toString('utf8'));
}

function memoryLogger() {
  const lines = [];
  const at = (level) => (event, fields = {}) => lines.push({ level, event, ...fields });
  return { logger: { info: at('info'), warn: at('warn'), error: at('error') }, lines };
}

/** A web trigger event signed with `secret`. */
function signed(payload, secret) {
  const body = JSON.stringify(payload);
  return {
    body,
    headers: { 'x-blast-timestamp': [NOW_SECONDS], 'x-blast-signature': [sign(body, NOW_SECONDS, secret)] },
  };
}

describe('connection codes', () => {
  test('a code carries this site\'s web trigger URL and a new secret', async () => {
    const { connection, kv } = setup();
    const { code, createdAt } = await connection.createCode('admin-1');

    assert.deepEqual(decode(code), { url: TRIGGER_URL, secret: 'A'.repeat(43) });
    assert.equal(createdAt, NOW.toISOString());
    assert.equal(await connection.signingSecret(), 'A'.repeat(43));
    // The secret lives only in secret storage, and the code itself is stored nowhere.
    assert.deepEqual(kv.secrets.get(SECRET_KEY), { secret: 'A'.repeat(43), createdAt, createdBy: 'admin-1' });
    assert.ok(![...kv.data.values()].some((value) => JSON.stringify(value).includes('A'.repeat(43))));
  });

  test('formatConnectionCode is base64url JSON behind the prefix (no padding, URL-safe)', () => {
    const code = formatConnectionCode(TRIGGER_URL, 'x'.repeat(43));
    assert.match(code, /^blast1\.[A-Za-z0-9_-]+$/);
  });

  test('a new code replaces the old secret and resets "last message"', async () => {
    const { connection } = setup();
    await connection.createCode('admin-1');
    await connection.recordMessage('pull_request_check');
    assert.ok((await connection.status()).lastMessage);

    await connection.createCode('admin-2');
    assert.equal(await connection.signingSecret(), 'B'.repeat(43));
    const status = await connection.status();
    assert.equal(status.code?.createdBy, 'admin-2');
    assert.equal(status.lastMessage, null);
  });

  test('refuses to make a code for a non-https address or with a short secret', async () => {
    const http = createConnection({ kvs: createMemoryKv(), getTriggerUrl: async () => 'http://x', randomSecret: secrets(), now: () => NOW });
    await assert.rejects(http.createCode(null), /https/);
    const short = createConnection({ kvs: createMemoryKv(), getTriggerUrl: async () => TRIGGER_URL, randomSecret: () => 'short', now: () => NOW });
    await assert.rejects(short.createCode(null), /too short/);
  });
});

describe('connection status and secret', () => {
  test('not connected: no secret at all', async () => {
    const { connection } = setup();
    assert.equal(await connection.signingSecret(), undefined);
    assert.deepEqual(await connection.status(), { code: null, usingAppVariable: false, lastMessage: null });
  });

  test('the developer\'s Forge variable is used only until a code exists', async () => {
    const { connection } = setup({ fallbackSecret: 'from-forge-variable' });
    assert.equal(await connection.signingSecret(), 'from-forge-variable');
    assert.equal((await connection.status()).usingAppVariable, true);

    await connection.createCode('admin-1');
    assert.equal(await connection.signingSecret(), 'A'.repeat(43));
    assert.equal((await connection.status()).usingAppVariable, false);
  });

  test('disconnect forgets the code (and does not fall back to nothing unexpected)', async () => {
    const { connection } = setup();
    await connection.createCode('admin-1');
    await connection.recordMessage('connection_test');
    await connection.disconnect();
    assert.equal(await connection.signingSecret(), undefined);
    assert.deepEqual(await connection.status(), { code: null, usingAppVariable: false, lastMessage: null });
  });

  test('recordMessage keeps only known message types', async () => {
    const { connection, kv } = setup();
    await connection.recordMessage('connection_test');
    assert.deepEqual(kv.data.get(LAST_MESSAGE_KEY), { at: NOW.toISOString(), type: 'connection_test' });
    await connection.recordMessage('<script>');
    assert.equal(kv.data.get(LAST_MESSAGE_KEY).type, 'other');
  });

  test('damaged stored values read as "not connected"', async () => {
    const kv = createMemoryKv({ [LAST_MESSAGE_KEY]: { at: 'yesterday' } });
    kv.secrets.set(SECRET_KEY, { secret: 'short' });
    const { connection } = setup({ kv });
    assert.equal(await connection.signingSecret(), undefined);
    assert.deepEqual(await connection.status(), { code: null, usingAppVariable: false, lastMessage: null });
  });
});

describe('the web trigger with a connection', () => {
  function handlerFor(connection, kv, extra = {}) {
    const { logger, lines } = memoryLogger();
    const handler = createIngestHandler({
      getSecret: () => connection.signingSecret(),
      connection,
      stores: createStores(kv),
      now: () => NOW,
      logger,
      ...extra,
    });
    return { handler, lines };
  }

  test('a connection test signed with the code\'s secret lists the watched APIs and counts as a message', async () => {
    const { connection, kv } = setup();
    const { code } = await connection.createCode('admin-1');
    const { handler } = handlerFor(connection, kv);

    const response = await handler(signed({ schemaVersion: 1, type: CONNECTION_TEST_TYPE }, decode(code).secret));
    assert.equal(response.statusCode, 200);
    assert.deepEqual(JSON.parse(response.body), { ok: true, apis: [{ name: 'Payments API', repository: 'vr-codegeist/payments-api' }] });
    assert.equal((await connection.status()).lastMessage?.type, 'connection_test');
  });

  test('the Try it sample API is not listed: it is not a Bitbucket repository', async () => {
    const { registry } = withSample(demoRegistry(), 'CHK', '712020:owner');
    assert.ok(registry.apis.some((api) => api.id === 'sample-payments-api'), 'the sample is in the registry');
    const { connection, kv } = setup({ kv: createMemoryKv({ [REGISTRY_KEY]: registry }) });
    const { code } = await connection.createCode('admin-1');
    const { handler } = handlerFor(connection, kv);

    const response = await handler(signed({ schemaVersion: 1, type: CONNECTION_TEST_TYPE }, decode(code).secret));
    assert.deepEqual(JSON.parse(response.body).apis, [{ name: 'Payments API', repository: 'vr-codegeist/payments-api' }]);
  });

  test('after a new code, messages signed with the old secret are refused', async () => {
    const { connection, kv } = setup();
    const old = decode((await connection.createCode('admin-1')).code).secret;
    await connection.createCode('admin-1');
    const { handler, lines } = handlerFor(connection, kv);

    const response = await handler(signed({ schemaVersion: 1, type: CONNECTION_TEST_TYPE }, old));
    assert.equal(response.statusCode, 401);
    assert.equal(lines[0].event, 'ingest.rejected');
    assert.equal((await connection.status()).lastMessage, null, 'a refused message is not "connected"');
  });

  test('a pull request check is recorded as such', async () => {
    const { connection, kv } = setup();
    const secret = decode((await connection.createCode('admin-1')).code).secret;
    const { handler } = handlerFor(connection, kv);

    const response = await handler(signed(demoPayload(), secret));
    assert.equal(response.statusCode, 200);
    assert.equal((await connection.status()).lastMessage?.type, 'pull_request_check');
  });

  test('not connected: every message is refused as "not configured"', async () => {
    const { connection, kv } = setup();
    const { handler, lines } = handlerFor(connection, kv);
    const response = await handler(signed({ schemaVersion: 1, type: CONNECTION_TEST_TYPE }, 'anything'));
    assert.equal(response.statusCode, 500);
    assert.equal(lines[0].event, 'ingest.not_configured');
  });

  test('a storage failure reading the secret fails safely', async () => {
    const { kv } = setup();
    const broken = { signingSecret: async () => { throw new Error('kvs down'); }, recordMessage: async () => {} };
    const { handler, lines } = handlerFor(broken, kv);
    const response = await handler(signed({ schemaVersion: 1, type: CONNECTION_TEST_TYPE }, 'x'));
    assert.equal(response.statusCode, 500);
    assert.deepEqual(JSON.parse(response.body), { error: 'internal_error' });
    assert.equal(lines[0].event, 'ingest.secret_read_failed');
  });

  test('failing to note the message never fails the check itself', async () => {
    const { connection, kv } = setup();
    const secret = decode((await connection.createCode('admin-1')).code).secret;
    const flaky = { signingSecret: () => connection.signingSecret(), recordMessage: async () => { throw new Error('write failed'); } };
    const { handler, lines } = handlerFor(flaky, kv);

    const response = await handler(signed(demoPayload(), secret));
    assert.equal(response.statusCode, 200);
    assert.ok(lines.some((line) => line.event === 'ingest.record_message_failed'));
  });

  test('a connection test with an unknown schema version is refused', async () => {
    const { connection, kv } = setup();
    const secret = decode((await connection.createCode('admin-1')).code).secret;
    const { handler } = handlerFor(connection, kv);
    const response = await handler(signed({ schemaVersion: 2, type: CONNECTION_TEST_TYPE }, secret));
    assert.equal(response.statusCode, 400);
  });
});
