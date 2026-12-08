// @ts-check
/**
 * Sending breaking changes to the Blast Radius Jira app and reading its verdict.
 *
 * Web trigger URLs are public, so every request is signed:
 *   x-blast-timestamp: unix seconds
 *   x-blast-signature: hex HMAC-SHA256 of "<timestamp>.<body>" with the shared secret
 * The Jira app rejects requests with a bad signature or older than 5 minutes.
 */
import crypto from 'node:crypto';

/** Give up on Jira after this long, so the merge check never hangs. */
const DEFAULT_TIMEOUT_MS = 10_000;

/** Never send more than this many breaking changes in one request. */
export const MAX_CHANGES_PER_REQUEST = 100;

export class JiraClientError extends Error {
  /**
   * @param {'unreachable'|'timeout'|'http_error'|'bad_reply'} reason
   * @param {string} message
   * @param {number} [status]
   */
  constructor(reason, message, status) {
    super(message);
    this.name = 'JiraClientError';
    this.reason = reason;
    this.status = status;
  }
}

/**
 * The HMAC signature for a request body.
 * @param {string} body
 * @param {string} timestamp  Unix seconds, as a string.
 * @param {string} secret
 */
export function signRequest(body, timestamp, secret) {
  return crypto.createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
}

/**
 * @typedef {Object} JiraVerdict
 * @property {'blocked'|'passed'} verdict
 * @property {string} message
 * @property {string[]} affectedTeams
 * @property {TeamSummary[]} teams              Details per affected team (for the PR report).
 * @property {string | null} providerWorkItem  e.g. "PAY-1".
 */

/**
 * @typedef {Object} TeamSummary
 * @property {string} team
 * @property {string} project
 * @property {string | null} workItem
 * @property {boolean} acknowledged
 * @property {string[]} operations   "GET /refunds/{refundId}", …
 */

/** At most this many teams / operations per team are read from a reply. */
const MAX_TEAMS = 50;
const MAX_OPERATIONS = 200;

/**
 * @typedef {(url: string, init: { method: string, headers: Record<string, string>, body: string }) =>
 *   Promise<{ ok: boolean, status: number, text(): Promise<string> }>} FetchFn
 */

/**
 * @param {Object} options
 * @param {string} options.url        The Jira app's web trigger URL.
 * @param {string} options.secret     The shared signing secret.
 * @param {FetchFn} options.fetch     Forge's fetch in production; a fake in tests.
 * @param {() => number} [options.now]  Clock in milliseconds (injectable for tests).
 * @param {number} [options.timeoutMs]
 */
export function createJiraClient({ url, secret, fetch, now = Date.now, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  /**
   * POST a signed JSON message to the Jira app; resolve with the reply text.
   * @param {Record<string, unknown>} payload  Must be JSON-serialisable.
   * @returns {Promise<string>}
   */
  async function send(payload) {
    const body = JSON.stringify(payload);
    const timestamp = Math.floor(now() / 1000).toString();

    let response;
    try {
      response = await withTimeout(
        fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-blast-timestamp': timestamp,
            'x-blast-signature': signRequest(body, timestamp, secret),
          },
          body,
        }),
        timeoutMs,
      );
    } catch (error) {
      if (error instanceof JiraClientError) throw error;
      // Only the error's type name: network error texts can contain the
      // web trigger URL, which is a secret and must never reach the logs.
      throw new JiraClientError('unreachable', `Could not reach the Jira app (${errorName(error)})`);
    }

    const text = await response.text();
    if (!response.ok) {
      throw new JiraClientError('http_error', `The Jira app replied ${response.status}`, response.status);
    }
    return text;
  }

  return {
    /**
     * Send the PR's breaking changes; resolve with Jira's verdict.
     * @param {Record<string, unknown>} payload  Must be JSON-serialisable.
     * @returns {Promise<JiraVerdict>}
     */
    async reportBreakingChanges(payload) {
      return parseVerdict(await send(payload));
    },

    /**
     * Tell Jira a pull request was merged or declined.
     * Resolves with whether Blast Radius tracks this PR (false: it never had
     * breaking changes in a registered contract, so there was nothing to record).
     * @param {Record<string, unknown>} payload  See src/pull-request-closed.js.
     * @returns {Promise<{ tracked: boolean }>}
     */
    async reportPullRequestClosed(payload) {
      const text = await send(payload);
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        throw new JiraClientError('bad_reply', 'The Jira app replied with invalid JSON');
      }
      if (data === null || typeof data !== 'object' || data.ok !== true) {
        throw new JiraClientError('bad_reply', 'The Jira app replied with an unexpected format');
      }
      return { tracked: data.tracked === true };
    },

    /**
     * Check that Jira accepts our signature (used by the workspace settings
     * page right after a connection code is pasted). Resolves with the APIs
     * that Jira site watches, so the admin sees what they're connected to.
     * @returns {Promise<{ apis: Array<{ name: string, repository: string }> }>}
     */
    async testConnection() {
      const text = await send({ schemaVersion: 1, type: CONNECTION_TEST_TYPE });
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        throw new JiraClientError('bad_reply', 'The Jira app replied with invalid JSON');
      }
      // Older Jira app versions don't know this message and reply without ok: true.
      if (data === null || typeof data !== 'object' || data.ok !== true) {
        throw new JiraClientError('bad_reply', 'The Jira app replied with an unexpected format');
      }
      const apis = Array.isArray(data.apis) ? data.apis : [];
      return {
        apis: apis
          .filter((/** @type {any} */ api) => typeof api?.name === 'string' && typeof api?.repository === 'string')
          .slice(0, MAX_TEAMS)
          .map((/** @type {{ name: string, repository: string }} */ api) => ({ name: api.name, repository: api.repository })),
      };
    },
  };
}

/** The message type for a connection test (Jira: src/domain/payload.js). */
export const CONNECTION_TEST_TYPE = 'connection_test';

/**
 * Check that Jira's reply has the shape we expect, so a bad reply can never
 * be mistaken for a pass.
 * @param {string} text
 * @returns {JiraVerdict}
 */
export function parseVerdict(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new JiraClientError('bad_reply', 'The Jira app replied with invalid JSON');
  }
  if (data === null || typeof data !== 'object') {
    throw new JiraClientError('bad_reply', 'The Jira app replied with an unexpected format');
  }
  if (data.verdict !== 'blocked' && data.verdict !== 'passed') {
    throw new JiraClientError('bad_reply', 'The Jira app replied without a valid verdict');
  }
  return {
    verdict: data.verdict,
    message: typeof data.message === 'string' ? data.message : '',
    affectedTeams: Array.isArray(data.affectedTeams)
      ? data.affectedTeams.filter((/** @type {unknown} */ team) => typeof team === 'string')
      : [],
    // Older Jira app versions don't send these; anything malformed is dropped.
    teams: Array.isArray(data.teams) ? data.teams.slice(0, MAX_TEAMS).map(readTeam).filter(isTeam) : [],
    providerWorkItem: typeof data.providerWorkItem === 'string' ? data.providerWorkItem : null,
  };
}

/**
 * @param {unknown} value
 * @returns {TeamSummary | null}
 */
function readTeam(value) {
  if (value === null || typeof value !== 'object') return null;
  const team = /** @type {Record<string, unknown>} */ (value);
  if (typeof team.team !== 'string' || typeof team.acknowledged !== 'boolean' || !Array.isArray(team.operations)) return null;
  return {
    team: team.team,
    project: typeof team.project === 'string' ? team.project : '',
    workItem: typeof team.workItem === 'string' ? team.workItem : null,
    acknowledged: team.acknowledged,
    operations: team.operations.filter((op) => typeof op === 'string').slice(0, MAX_OPERATIONS),
  };
}

/**
 * @param {TeamSummary | null} team
 * @returns {team is TeamSummary}
 */
function isTeam(team) {
  return team !== null;
}

/**
 * Reject if `promise` takes longer than `ms`.
 * @template T
 * @param {Promise<T>} promise
 * @param {number} ms
 * @returns {Promise<T>}
 */
function withTimeout(promise, ms) {
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  const timeout = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new JiraClientError('timeout', `The Jira app did not reply within ${ms / 1000} s`)), ms);
  });
  return /** @type {Promise<T>} */ (Promise.race([promise, timeout])).finally(() => clearTimeout(timer));
}

/** @param {unknown} error */
function errorName(error) {
  return error instanceof Error ? error.name : typeof error;
}
