/**
 * Tests for telling Jira that a pull request was merged or declined.
 * Run with:  npm test
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { readPullRequestClosedEvent, createPullRequestClosedHandler } from '../src/pull-request-closed.js';
import { createJiraClient, signRequest } from '../src/jira/jira-client.js';

const NOW = new Date('2026-12-09T10:00:00Z');
const WORKSPACE = '{7bff2d2a-4f70-4b0f-b663-f034cef63341}';
const REPOSITORY = '{e6c572ff-d533-4e21-a645-1d582cccff70}';

/** A merged event shaped like the Forge docs' example. */
const mergedEvent = (overrides = {}) => ({
  eventType: 'avi:bitbucket:fulfilled:pullrequest',
  timestamp: '2026-12-09T09:58:00.000Z',
  selfGenerated: false,
  actor: { type: 'user', accountId: '5ffed3379edf280075d75b20', uuid: '{cc8e193d-0000-4000-8000-000000000000}' },
  workspace: { uuid: WORKSPACE },
  repository: { uuid: REPOSITORY, slug: 'payments-api' },
  project: { uuid: '{1860e69a-0000-4000-8000-000000000000}' },
  pullrequest: { id: 3, state: 'MERGED', mergeCommit: { hash: '71e4ecfcd2ba' }, title: { value: 'Require customerId', truncated: false } },
  ...overrides,
});

function memoryLogger() {
  const lines = [];
  const at = (level) => (event, fields = {}) => lines.push({ level, event, ...fields });
  return { logger: { info: at('info'), warn: at('warn'), error: at('error') }, lines };
}

/** A Jira client over a fake fetch that answers like the Jira web trigger. */
function fakeJira({ status = 200, reply = { ok: true, tracked: true } } = {}) {
  const requests = [];
  const fetch = async (url, init) => {
    requests.push({ url, ...init });
    return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(reply) };
  };
  return { jira: createJiraClient({ url: 'https://trigger.example/secret-path', secret: 's3cret', fetch, now: () => NOW.getTime() }), requests };
}

describe('reading the event', () => {
  test('merged and declined', () => {
    assert.deepEqual(readPullRequestClosedEvent(mergedEvent(), NOW), {
      workspace: WORKSPACE,
      repository: REPOSITORY,
      pullRequestId: 3,
      state: 'merged',
      closedAt: '2026-12-09T09:58:00.000Z',
    });
    const declined = mergedEvent({ eventType: 'avi:bitbucket:rejected:pullrequest', pullrequest: { id: 3, state: 'DECLINED' } });
    assert.equal(readPullRequestClosedEvent(declined, NOW)?.state, 'declined');
  });

  test('without a usable timestamp, now is used', () => {
    assert.equal(readPullRequestClosedEvent(mergedEvent({ timestamp: 'soon' }), NOW)?.closedAt, NOW.toISOString());
  });

  test('the pull request state is the fallback when the event name is unknown', () => {
    assert.equal(readPullRequestClosedEvent(mergedEvent({ eventType: undefined }), NOW)?.state, 'merged');
  });

  test('anything else is ignored', () => {
    for (const event of [
      null,
      {},
      mergedEvent({ eventType: 'avi:bitbucket:created:pullrequest', pullrequest: { id: 3, state: 'OPEN' } }),
      mergedEvent({ repository: { uuid: 'payments-api' } }),
      mergedEvent({ workspace: {} }),
      mergedEvent({ pullrequest: { id: '3', state: 'MERGED' } }),
    ]) {
      assert.equal(readPullRequestClosedEvent(event, NOW), null);
    }
  });
});

describe('telling Jira', () => {
  test('sends a signed "pull_request_closed" message and logs the outcome', async () => {
    const { jira, requests } = fakeJira();
    const { logger, lines } = memoryLogger();
    await createPullRequestClosedHandler({ jira, logger, now: () => NOW })(mergedEvent());

    assert.equal(requests.length, 1);
    const [request] = requests;
    assert.deepEqual(JSON.parse(request.body), {
      schemaVersion: 1,
      type: 'pull_request_closed',
      workspace: WORKSPACE,
      repository: REPOSITORY,
      pullRequestId: 3,
      state: 'merged',
      closedAt: '2026-12-09T09:58:00.000Z',
    });
    const timestamp = request.headers['x-blast-timestamp'];
    assert.equal(request.headers['x-blast-signature'], signRequest(request.body, timestamp, 's3cret'));
    assert.deepEqual(lines, [{ level: 'info', event: 'pr_closed.reported', repository: REPOSITORY, pullRequestId: 3, state: 'merged', tracked: true }]);
  });

  test('a PR Blast Radius does not track is fine', async () => {
    const { jira } = fakeJira({ reply: { ok: true, tracked: false } });
    const { logger, lines } = memoryLogger();
    await createPullRequestClosedHandler({ jira, logger })(mergedEvent());
    assert.equal(lines[0].tracked, false);
  });

  test('Jira failing or replying oddly is logged, never thrown, and the URL is never logged', async () => {
    for (const [options, reason] of [
      [{ status: 500 }, 'http_error'],
      [{ reply: { verdict: 'passed' } }, 'bad_reply'],
    ]) {
      const { jira } = fakeJira(options);
      const { logger, lines } = memoryLogger();
      await createPullRequestClosedHandler({ jira, logger })(mergedEvent());
      assert.equal(lines[0].event, 'pr_closed.failed');
      assert.equal(lines[0].reason, reason);
      assert.ok(!JSON.stringify(lines).includes('trigger.example'));
    }
  });

  test('an unexpected event or a missing configuration does nothing', async () => {
    const { jira, requests } = fakeJira();
    const { logger, lines } = memoryLogger();
    await createPullRequestClosedHandler({ jira, logger })({ eventType: 'avi:bitbucket:created:pullrequest' });
    await createPullRequestClosedHandler({ jira: null, logger })(mergedEvent());
    assert.equal(requests.length, 0);
    assert.deepEqual(lines.map((l) => l.event), ['pr_closed.invalid_event', 'pr_closed.not_configured']);
  });
});
