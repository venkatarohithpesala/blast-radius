/**
 * Unit tests for signing and sending requests to the Jira app.
 * Run with:  npm test
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { signRequest, createJiraClient, parseVerdict, JiraClientError } from '../src/jira/jira-client.js';

const URL = 'https://trigger.example/secret-path';
const SECRET = 'test-secret';

/** A fake fetch that records the request and returns a fixed reply. */
function fakeFetch(status, body) {
  const requests = [];
  const fetch = async (url, init) => {
    requests.push({ url, ...init });
    return { ok: status >= 200 && status < 300, status, text: async () => body };
  };
  return { fetch, requests };
}

describe('signRequest', () => {
  test('matches a known HMAC-SHA256 value (cross-checked with OpenSSL)', () => {
    assert.equal(
      signRequest('{"hello":"world"}', '1765000000', SECRET),
      '6c738ae39e9d3e7af743550eabda1766cda8ef839ec7d906325fe1b235f5f8cf',
    );
  });

  test('changes when the body, time or secret changes', () => {
    const base = signRequest('{}', '1', SECRET);
    assert.notEqual(signRequest('{ }', '1', SECRET), base);
    assert.notEqual(signRequest('{}', '2', SECRET), base);
    assert.notEqual(signRequest('{}', '1', 'other'), base);
  });
});

describe('reportBreakingChanges', () => {
  test('sends a signed JSON POST and returns the verdict', async () => {
    const { fetch, requests } = fakeFetch(200, JSON.stringify({ verdict: 'blocked', message: 'Ack needed', affectedTeams: ['Checkout'] }));
    const client = createJiraClient({ url: URL, secret: SECRET, fetch, now: () => 1765000000_000 });

    const verdict = await client.reportBreakingChanges({ hello: 'world' });

    assert.deepEqual(verdict, { verdict: 'blocked', message: 'Ack needed', affectedTeams: ['Checkout'], teams: [], providerWorkItem: null });
    assert.equal(requests.length, 1);
    const [request] = requests;
    assert.equal(request.url, URL);
    assert.equal(request.method, 'POST');
    assert.equal(request.body, '{"hello":"world"}');
    assert.equal(request.headers['x-blast-timestamp'], '1765000000');
    assert.equal(request.headers['x-blast-signature'], '6c738ae39e9d3e7af743550eabda1766cda8ef839ec7d906325fe1b235f5f8cf');
  });

  test('an error status becomes http_error', async () => {
    const { fetch } = fakeFetch(401, '{"error":"bad_signature"}');
    await assert.rejects(
      createJiraClient({ url: URL, secret: SECRET, fetch }).reportBreakingChanges({}),
      (error) => error instanceof JiraClientError && error.reason === 'http_error' && error.status === 401,
    );
  });

  test('a network failure becomes unreachable, without leaking the URL', async () => {
    const fetch = async () => {
      throw new TypeError(`fetch failed for ${URL}`);
    };
    await assert.rejects(createJiraClient({ url: URL, secret: SECRET, fetch }).reportBreakingChanges({}), (error) => {
      assert.ok(error instanceof JiraClientError);
      assert.equal(error.reason, 'unreachable');
      assert.ok(!error.message.includes('trigger.example'), 'URL must not appear in the message');
      return true;
    });
  });

  test('a slow Jira times out', async () => {
    const fetch = () => new Promise(() => {}); // never answers
    await assert.rejects(
      createJiraClient({ url: URL, secret: SECRET, fetch, timeoutMs: 20 }).reportBreakingChanges({}),
      (error) => error instanceof JiraClientError && error.reason === 'timeout',
    );
  });
});

describe('parseVerdict', () => {
  test('accepts both verdicts and cleans up the team list', () => {
    assert.deepEqual(parseVerdict('{"verdict":"passed"}'), { verdict: 'passed', message: '', affectedTeams: [], teams: [], providerWorkItem: null });
    assert.deepEqual(parseVerdict('{"verdict":"blocked","message":"m","affectedTeams":["A",3,null,"B"]}'), {
      verdict: 'blocked',
      message: 'm',
      affectedTeams: ['A', 'B'],
      teams: [],
      providerWorkItem: null,
    });
  });

  test('reads the team details for the PR report, dropping anything malformed', () => {
    const verdict = parseVerdict(
      JSON.stringify({
        verdict: 'blocked',
        message: 'm',
        affectedTeams: ['Ledger'],
        providerWorkItem: 'PAY-1',
        teams: [
          { team: 'Ledger', project: 'LED', workItem: 'LED-1', acknowledged: false, operations: ['GET /refunds/{refundId}', 7] },
          { team: 'No ack flag', operations: [] },
          'nonsense',
          { team: 'Checkout', acknowledged: true, operations: [] },
        ],
      }),
    );
    assert.equal(verdict.providerWorkItem, 'PAY-1');
    assert.deepEqual(verdict.teams, [
      { team: 'Ledger', project: 'LED', workItem: 'LED-1', acknowledged: false, operations: ['GET /refunds/{refundId}'] },
      { team: 'Checkout', project: '', workItem: null, acknowledged: true, operations: [] },
    ]);
  });

  test('never treats a bad reply as a pass', () => {
    for (const text of ['not json', 'null', '[]', '{}', '{"verdict":"ok"}', '"passed"']) {
      assert.throws(() => parseVerdict(text), JiraClientError, text);
    }
  });
});
