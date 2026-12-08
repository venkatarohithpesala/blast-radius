/**
 * Tests for connecting this Bitbucket workspace to a Jira site:
 * reading connection codes, storing them, and the settings page's actions.
 * (The full pairing with the real Jira app is in blast-radius-jira/test/end-to-end.test.js.)
 * Run with:  npm test
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { parseConnectionCode, isTriggerUrl, CODE_PREFIX } from '../src/connection/connection-code.js';
import { createConnectionStore, readAppVariables, currentConnection, CONNECTION_KEY } from '../src/connection/connection-store.js';
import { createSettingsActions, connectedMessage } from '../src/connection/settings-actions.js';
import { createJiraClient, JiraClientError } from '../src/jira/jira-client.js';
import { isSettingsPageCall, describeContext } from '../src/connection/settings-module.js';

const URL_V2 = 'https://0b1c2d3e-0000-4000-8000-000000000001.webtrigger.atlassian.app/public/AbCdEf123';
const SECRET = 'S'.repeat(43);
const NOW = new Date('2026-12-09T10:00:00Z');

/** A code exactly as the Jira app makes it (blast-radius-jira/src/connection/connection.js). */
const makeCode = (data) => CODE_PREFIX + Buffer.from(JSON.stringify(data), 'utf8').toString('base64url');
const GOOD_CODE = makeCode({ url: URL_V2, secret: SECRET });

/** Forge secret storage, in memory. */
function memorySecrets() {
  const secrets = new Map();
  return {
    secrets,
    async getSecret(key) {
      return secrets.has(key) ? structuredClone(secrets.get(key)) : undefined;
    },
    async setSecret(key, value) {
      secrets.set(key, structuredClone(value));
    },
    async deleteSecret(key) {
      secrets.delete(key);
    },
  };
}

function memoryLogger() {
  const lines = [];
  const at = (level) => (event, fields = {}) => lines.push({ level, event, ...fields });
  return { logger: { info: at('info'), warn: at('warn'), error: at('error') }, lines };
}

describe('reading a connection code', () => {
  test('a good code, even with spaces or line breaks from copying', () => {
    const expected = { ok: true, connection: { url: URL_V2, secret: SECRET } };
    assert.deepEqual(parseConnectionCode(GOOD_CODE), expected);
    assert.deepEqual(parseConnectionCode(`  ${GOOD_CODE.slice(0, 30)}\n${GOOD_CODE.slice(30)}\n`), expected);
  });

  test('empty, foreign, damaged or too long input gets a clear message', () => {
    const cases = [
      ['', /Paste the connection code/],
      [undefined, /Paste the connection code/],
      ['hello', /not a Blast Radius connection code/],
      [`blast1.${'x'.repeat(3000)}`, /not a Blast Radius connection code/],
      ['blast1.%%%', /damaged/],
      [`blast1.${Buffer.from('not json').toString('base64url')}`, /damaged/],
      [makeCode({ url: URL_V2 }), /damaged/],
      [makeCode({ url: URL_V2, secret: 'short' }), /damaged/],
      [makeCode({ url: URL_V2, secret: `${'S'.repeat(42)}!` }), /damaged/],
    ];
    for (const [input, message] of cases) {
      const result = parseConnectionCode(input);
      assert.equal(result.ok, false, String(input));
      assert.match(result.error, message, String(input));
    }
  });

  test('a code pointing anywhere but a Forge web trigger is refused', () => {
    for (const url of [
      'http://0b1c2d3e.webtrigger.atlassian.app/public/x',
      'https://evil.example/public/x',
      'https://webtrigger.atlassian.app/public/x',
      'https://0b1c2d3e.webtrigger.atlassian.app.evil.example/x',
      'https://user:pass@0b1c2d3e.webtrigger.atlassian.app/x',
      'https://0b1c2d3e.webtrigger.atlassian.app:8443/x',
      'not a url',
    ]) {
      assert.equal(isTriggerUrl(url), false, url);
      assert.match(parseConnectionCode(makeCode({ url, secret: SECRET })).error, /does not point to a Blast Radius Jira app/, url);
    }
    assert.equal(isTriggerUrl(URL_V2), true);
  });
});

describe('storing the connection', () => {
  test('saved in secret storage, read back, cleared', async () => {
    const kvs = memorySecrets();
    const store = createConnectionStore(kvs);
    assert.equal(await store.get(), null);

    const saved = { url: URL_V2, secret: SECRET, savedAt: NOW.toISOString(), savedBy: 'admin-1' };
    await store.save(saved);
    assert.deepEqual(kvs.secrets.get(CONNECTION_KEY), saved);
    assert.deepEqual(await store.get(), saved);

    await store.clear();
    assert.equal(await store.get(), null);
  });

  test('damaged or foreign stored values read as "not connected"', async () => {
    const kvs = memorySecrets();
    const store = createConnectionStore(kvs);
    for (const value of [null, 'text', { url: 'https://evil.example', secret: SECRET, savedAt: 'x', savedBy: null }, { url: URL_V2 }]) {
      kvs.secrets.set(CONNECTION_KEY, value);
      assert.equal(await store.get(), null, JSON.stringify(value));
    }
  });

  test('the workspace\'s own connection wins over the developer\'s Forge variables', async () => {
    const env = { BLAST_TRIGGER_URL: 'https://dev.example/trigger', BLAST_SHARED_SECRET: 'dev-secret' };
    assert.deepEqual(readAppVariables(env), { url: 'https://dev.example/trigger', secret: 'dev-secret' });
    assert.equal(readAppVariables({ BLAST_TRIGGER_URL: 'https://dev.example/trigger' }), null);

    const store = createConnectionStore(memorySecrets());
    assert.deepEqual(await currentConnection(store, env), { url: 'https://dev.example/trigger', secret: 'dev-secret' });
    await store.save({ url: URL_V2, secret: SECRET, savedAt: NOW.toISOString(), savedBy: null });
    assert.deepEqual(await currentConnection(store, env), { url: URL_V2, secret: SECRET });
    assert.equal(await currentConnection(createConnectionStore(memorySecrets()), {}), null);
  });
});

describe('the settings page', () => {
  /**
   * @param {object} [options]
   * @param {(connection) => Promise<any>} [options.jira]  What testConnection does.
   * @param {object | null} [options.fallback]
   */
  function setup({ jira = async () => ({ apis: [{ name: 'Payments API', repository: 'vr-codegeist/payments-api' }] }), fallback = null } = {}) {
    const kvs = memorySecrets();
    const tested = [];
    const { logger, lines } = memoryLogger();
    const actions = createSettingsActions({
      store: createConnectionStore(kvs),
      createClient: (connection) => ({
        testConnection: async () => {
          tested.push(connection);
          return jira(connection);
        },
      }),
      fallback,
      logger,
      now: () => NOW,
    });
    return { actions, kvs, tested, lines };
  }

  test('save tests the code with Jira first, then stores it', async () => {
    const { actions, kvs, tested, lines } = setup();
    const result = await actions.save(GOOD_CODE, 'admin-1');

    assert.deepEqual(result, {
      ok: true,
      view: { connected: true, savedAt: NOW.toISOString(), usingAppVariables: false },
      apis: [{ name: 'Payments API', repository: 'vr-codegeist/payments-api' }],
      message: 'Connected to Jira. It watches 1 API: Payments API (vr-codegeist/payments-api).',
    });
    assert.deepEqual(tested, [{ url: URL_V2, secret: SECRET }]);
    assert.deepEqual(kvs.secrets.get(CONNECTION_KEY), { url: URL_V2, secret: SECRET, savedAt: NOW.toISOString(), savedBy: 'admin-1' });
    // Audit line without the secret or the URL.
    assert.deepEqual(lines, [{ level: 'info', event: 'settings.connected', accountId: 'admin-1', apis: 1 }]);
    assert.ok(!JSON.stringify(result).includes(SECRET));
  });

  test('a code Jira rejects is not saved, and the message says what to do', async () => {
    const cases = [
      [new JiraClientError('http_error', 'The Jira app replied 401', 401), /replaced by a newer one or removed/],
      [new JiraClientError('http_error', 'The Jira app replied 404', 404), /didn't recognise the address/],
      [new JiraClientError('timeout', 'slow'), /Couldn't reach Jira/],
      [new JiraClientError('unreachable', 'down'), /Couldn't reach Jira/],
      [new JiraClientError('bad_reply', 'odd'), /not like Blast Radius does/],
      [new Error('boom'), /Something went wrong/],
    ];
    for (const [error, message] of cases) {
      const { actions, kvs, lines } = setup({ jira: async () => { throw error; } });
      const result = await actions.save(GOOD_CODE, 'admin-1');
      assert.equal(result.ok, false);
      assert.match(result.error, /^Not saved\. /);
      assert.match(result.error, message);
      assert.equal(kvs.secrets.size, 0, 'nothing saved');
      assert.equal(lines[0].event, 'settings.connection_rejected');
      assert.ok(!JSON.stringify(lines).includes(SECRET));
    }
  });

  test('an unreadable code is refused without calling Jira', async () => {
    const { actions, tested } = setup();
    const result = await actions.save('hello', 'admin-1');
    assert.equal(result.ok, false);
    assert.match(result.error, /not a Blast Radius connection code/);
    assert.equal(tested.length, 0);
  });

  test('test, load and disconnect', async () => {
    const { actions, lines } = setup();
    assert.match((await actions.test()).error, /not connected to Jira yet/);

    await actions.save(GOOD_CODE, 'admin-1');
    const tested = await actions.test();
    assert.equal(tested.ok, true);
    assert.equal((await actions.load()).view.connected, true);

    const after = await actions.disconnect('admin-2');
    assert.deepEqual(after, { ok: true, view: { connected: false, savedAt: null, usingAppVariables: false } });
    assert.ok(lines.some((line) => line.event === 'settings.disconnected' && line.accountId === 'admin-2'));
  });

  test('the developer\'s Forge variables show as "connected (built-in)" and can be tested', async () => {
    const { actions, tested } = setup({ fallback: { url: 'https://dev.example/trigger', secret: 'dev-secret' } });
    assert.deepEqual((await actions.load()).view, { connected: true, savedAt: null, usingAppVariables: true });
    assert.equal((await actions.test()).ok, true);
    assert.deepEqual(tested, [{ url: 'https://dev.example/trigger', secret: 'dev-secret' }]);
  });

  test('connectedMessage for zero, one and several APIs', () => {
    assert.match(connectedMessage([]), /No APIs are registered there yet/);
    assert.equal(
      connectedMessage([
        { name: 'A', repository: 'w/a' },
        { name: 'B', repository: 'w/b' },
      ]),
      'Connected to Jira. It watches 2 APIs: A (w/a), B (w/b).',
    );
  });
});

describe('recognising calls from the settings page', () => {
  test('Bitbucket\'s context (no moduleKey, extension.type) and Jira-style moduleKey are both accepted', () => {
    // Shape seen live on 8 Dec 2026: moduleKey was null.
    assert.equal(isSettingsPageCall({ moduleKey: null, extension: { type: 'bitbucket:workspaceSettingsMenuPage', workspace: { uuid: '{x}' } } }), true);
    assert.equal(isSettingsPageCall({ moduleKey: 'blast-radius-settings' }), true);
  });

  test('anything else is refused', () => {
    for (const context of [
      undefined,
      {},
      { moduleKey: 'some-other-module', extension: { type: 'bitbucket:workspaceSettingsMenuPage' } },
      { extension: { type: 'bitbucket:repoSettingsMenuPage' } },
      { extension: {} },
    ]) {
      assert.equal(isSettingsPageCall(context), false, JSON.stringify(context));
    }
  });

  test('a refused call is described by field names only, never values', () => {
    const described = describeContext({ accountId: 'secret-account', moduleKey: null, extension: { type: 'x', workspace: { uuid: '{w}' } } });
    assert.deepEqual(described, {
      moduleKey: null,
      extensionType: 'x',
      contextFields: ['accountId', 'extension', 'moduleKey'],
      extensionFields: ['type', 'workspace'],
    });
    assert.ok(!JSON.stringify(described).includes('secret-account'));
  });
});

describe('the connection test message', () => {
  function client(reply, status = 200) {
    const requests = [];
    const fetch = async (url, init) => {
      requests.push({ url, ...init });
      return { ok: status < 300, status, text: async () => (typeof reply === 'string' ? reply : JSON.stringify(reply)) };
    };
    return { jira: createJiraClient({ url: URL_V2, secret: SECRET, fetch }), requests };
  }

  test('sends a signed connection_test and reads the API list', async () => {
    const { jira, requests } = client({ ok: true, apis: [{ name: 'Payments API', repository: 'w/p' }, { name: 3 }] });
    assert.deepEqual(await jira.testConnection(), { apis: [{ name: 'Payments API', repository: 'w/p' }] });
    assert.deepEqual(JSON.parse(requests[0].body), { schemaVersion: 1, type: 'connection_test' });
    assert.match(requests[0].headers['x-blast-signature'], /^[0-9a-f]{64}$/);
  });

  test('an older Jira app (or anything else) answering without ok: true is a bad reply', async () => {
    for (const reply of [{ verdict: 'passed' }, 'not json', null]) {
      await assert.rejects(client(reply).jira.testConnection(), (error) => error instanceof JiraClientError && error.reason === 'bad_reply');
    }
    await assert.rejects(client({ error: 'bad_signature' }, 401).jira.testConnection(), (error) => error.status === 401);
  });
});
