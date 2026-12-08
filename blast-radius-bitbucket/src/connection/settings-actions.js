// @ts-check
/**
 * What the Blast Radius workspace settings page can do (Bitbucket → Workspace
 * settings → Forge apps → Blast Radius). Wired to Forge in src/settings.js.
 *
 *   load        – is this workspace connected to Jira, and since when?
 *   save        – read a pasted connection code, TEST it against Jira, and only
 *                 then save it. A code that doesn't work is never saved, so a
 *                 typo can't silently break every pull request check.
 *   test        – test the saved connection again.
 *   disconnect  – forget the connection (checks then say "not connected").
 *
 * Answers are plain objects the page shows as is; they never contain the
 * secret or the web trigger URL (both stay on the server).
 */
import { parseConnectionCode } from './connection-code.js';
import { JiraClientError } from '../jira/jira-client.js';

/** @typedef {import('./connection-code.js').JiraConnection} JiraConnection */
/** @typedef {ReturnType<typeof import('./connection-store.js').createConnectionStore>} ConnectionStore */
/** @typedef {import('../merge-check.js').Logger} Logger */

/**
 * @typedef {Object} ConnectionView
 * @property {boolean} connected
 * @property {string | null} savedAt
 * @property {boolean} usingAppVariables  Connected through the app's own Forge
 *           variables (the developer's setup) rather than a pasted code.
 */

/**
 * @typedef {{ ok: true, view: ConnectionView, apis: Array<{ name: string, repository: string }>, message: string }
 *   | { ok: false, view: ConnectionView, error: string }} ActionResult
 */

/**
 * @param {Object} deps
 * @param {ConnectionStore} deps.store
 * @param {(connection: JiraConnection) => { testConnection(): Promise<{ apis: Array<{ name: string, repository: string }> }> }} deps.createClient
 * @param {JiraConnection | null} [deps.fallback]  From Forge variables, if set.
 * @param {Logger} deps.logger
 * @param {() => Date} [deps.now]
 */
export function createSettingsActions({ store, createClient, fallback = null, logger, now = () => new Date() }) {
  /** @returns {Promise<ConnectionView>} */
  async function view() {
    const stored = await store.get();
    if (stored) return { connected: true, savedAt: stored.savedAt, usingAppVariables: false };
    return { connected: fallback !== null, savedAt: null, usingAppVariables: fallback !== null };
  }

  /**
   * @param {JiraConnection} connection
   * @returns {Promise<{ ok: true, apis: Array<{ name: string, repository: string }> } | { ok: false, error: string, reason: string }>}
   */
  async function tryConnection(connection) {
    try {
      const { apis } = await createClient(connection).testConnection();
      return { ok: true, apis };
    } catch (error) {
      const reason = error instanceof JiraClientError ? error.reason : 'unexpected';
      const status = error instanceof JiraClientError ? (error.status ?? null) : null;
      return { ok: false, error: explain(reason, status), reason: status ? `${reason}_${status}` : reason };
    }
  }

  return {
    /** @returns {Promise<{ ok: true, view: ConnectionView }>} */
    async load() {
      return { ok: true, view: await view() };
    },

    /**
     * @param {unknown} code       What the admin pasted.
     * @param {string | null} accountId
     * @returns {Promise<ActionResult>}
     */
    async save(code, accountId) {
      const parsed = parseConnectionCode(code);
      if (!parsed.ok) return { ok: false, view: await view(), error: parsed.error };

      const tested = await tryConnection(parsed.connection);
      if (!tested.ok) {
        logger.warn('settings.connection_rejected', { reason: tested.reason, accountId });
        return { ok: false, view: await view(), error: `Not saved. ${tested.error}` };
      }
      await store.save({ ...parsed.connection, savedAt: now().toISOString(), savedBy: accountId });
      // Audit trail: who connected this workspace. Never the code itself.
      logger.info('settings.connected', { accountId, apis: tested.apis.length });
      return { ok: true, view: await view(), apis: tested.apis, message: connectedMessage(tested.apis) };
    },

    /** @returns {Promise<ActionResult>} */
    async test() {
      const connection = (await store.get()) ?? fallback;
      if (!connection) {
        return { ok: false, view: await view(), error: 'This workspace is not connected to Jira yet. Paste a connection code first.' };
      }
      const tested = await tryConnection(connection);
      if (!tested.ok) {
        logger.warn('settings.test_failed', { reason: tested.reason });
        return { ok: false, view: await view(), error: tested.error };
      }
      return { ok: true, view: await view(), apis: tested.apis, message: connectedMessage(tested.apis) };
    },

    /**
     * @param {string | null} accountId
     * @returns {Promise<{ ok: true, view: ConnectionView }>}
     */
    async disconnect(accountId) {
      await store.clear();
      logger.info('settings.disconnected', { accountId });
      return { ok: true, view: await view() };
    },
  };
}

/**
 * "Connected to Jira. It watches 1 API: Payments API (vr-codegeist/payments-api)."
 * @param {Array<{ name: string, repository: string }>} apis
 */
export function connectedMessage(apis) {
  if (apis.length === 0) {
    return 'Connected to Jira. No APIs are registered there yet: a Jira admin adds them in Settings → Apps → Blast Radius → Registry.';
  }
  const listed = apis.map((api) => `${api.name} (${api.repository})`).join(', ');
  return `Connected to Jira. It watches ${apis.length === 1 ? '1 API' : `${apis.length} APIs`}: ${listed}.`;
}

/**
 * A message that says what to do next. Never includes the URL (it is secret).
 * @param {string} reason
 * @param {number | null} status
 */
function explain(reason, status) {
  if (reason === 'http_error' && status === 401) {
    return 'Jira rejected this code: it was replaced by a newer one or removed. Create a new code in Jira and paste it here.';
  }
  if (reason === 'http_error' && status === 404) {
    return "Jira didn't recognise the address in this code. Is Blast Radius still installed on that Jira site? If so, create a new code.";
  }
  if (reason === 'timeout' || reason === 'unreachable') {
    return "Couldn't reach Jira. Try again in a minute.";
  }
  if (reason === 'bad_reply') {
    return 'Jira answered, but not like Blast Radius does. Make sure the Jira app is up to date, then try again.';
  }
  return 'Something went wrong while testing the connection. Try again, or check the app logs.';
}
