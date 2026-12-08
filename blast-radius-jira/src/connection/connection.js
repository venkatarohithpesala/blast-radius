// @ts-check
/**
 * Pairing this Jira site with a Bitbucket workspace.
 *
 * Every installation of Blast Radius gets its own web trigger address, and
 * Forge variables are shared by ALL installations, so the address and the
 * signing secret can't come from the app's configuration. Instead, a Jira admin
 * creates a "connection code" on the admin page (Bitbucket connection tab):
 *
 *   "blast1." + base64url(JSON.stringify({ url, secret }))
 *
 *   url     this installation's web trigger (webTrigger.getUrl("blast-ingest"))
 *   secret  32 random bytes, made for this site and kept in Forge SECRET storage
 *
 * A Bitbucket workspace admin pastes the code into the Bitbucket app's settings
 * page (blast-radius-bitbucket/src/connection/connection-code.js reads it).
 * From then on, every message must be signed with this site's secret.
 *
 *   - The code is shown once. Creating a new code replaces the secret, so the
 *     old one stops working at once (that is also how you revoke it).
 *   - The developer's own site may still use the Forge variable
 *     BLAST_SHARED_SECRET instead, until a code is created there.
 *   - Every verified message updates "last message from Bitbucket", so the
 *     admin page can show the connection is really working.
 */

export const CODE_PREFIX = 'blast1.';
/** Secret storage key: { secret, createdAt, createdBy }. */
export const SECRET_KEY = 'connection:secret';
/** Plain storage key: { at, type } of the last verified message. */
export const LAST_MESSAGE_KEY = 'connection:last-message';

/** Message types we record; anything else is stored as "other". */
const MESSAGE_TYPES = new Set(['pull_request_check', 'pull_request_closed', 'connection_test']);

/**
 * @typedef {Object} StoredSecret
 * @property {string} secret
 * @property {string} createdAt
 * @property {string | null} createdBy
 */

/**
 * @typedef {Object} ConnectionStatus
 * @property {{ createdAt: string, createdBy: string | null } | null} code   null: no code created yet.
 * @property {boolean} usingAppVariable  No code, but the developer's Forge variable is set.
 * @property {{ at: string, type: string } | null} lastMessage  Last verified message from Bitbucket.
 */

/**
 * The parts of @forge/kvs we use.
 * @typedef {{
 *   get(key: string): Promise<unknown>,
 *   set(key: string, value: unknown): Promise<void>,
 *   delete(key: string): Promise<void>,
 *   getSecret(key: string): Promise<unknown>,
 *   setSecret(key: string, value: unknown): Promise<void>,
 *   deleteSecret(key: string): Promise<void>,
 * }} ConnectionKvs
 */

/**
 * @param {string} url
 * @param {string} secret
 */
export function formatConnectionCode(url, secret) {
  return CODE_PREFIX + Buffer.from(JSON.stringify({ url, secret }), 'utf8').toString('base64url');
}

/**
 * @param {Object} deps
 * @param {ConnectionKvs} deps.kvs
 * @param {() => Promise<string>} deps.getTriggerUrl  webTrigger.getUrl('blast-ingest') in Forge.
 * @param {() => string} deps.randomSecret            crypto.randomBytes(32).toString('base64url') in Forge.
 * @param {() => Date} [deps.now]
 * @param {string | undefined} [deps.fallbackSecret]   process.env.BLAST_SHARED_SECRET.
 */
export function createConnection({ kvs, getTriggerUrl, randomSecret, now = () => new Date(), fallbackSecret }) {
  /** @returns {Promise<StoredSecret | null>} */
  async function storedSecret() {
    const value = await kvs.getSecret(SECRET_KEY);
    return looksLikeSecret(value) ? value : null;
  }

  return {
    /**
     * The secret incoming messages must be signed with, or undefined if this
     * site isn't connected at all (the web trigger then refuses everything).
     * @returns {Promise<string | undefined>}
     */
    async signingSecret() {
      return (await storedSecret())?.secret ?? (fallbackSecret || undefined);
    },

    /** @returns {Promise<ConnectionStatus>} */
    async status() {
      const stored = await storedSecret();
      const last = await kvs.get(LAST_MESSAGE_KEY);
      return {
        code: stored ? { createdAt: stored.createdAt, createdBy: stored.createdBy } : null,
        usingAppVariable: !stored && Boolean(fallbackSecret),
        lastMessage: looksLikeLastMessage(last) ? last : null,
      };
    },

    /**
     * Make a new code (replacing any earlier one) and return it. The code is
     * only ever in this return value: it is not stored as such and can't be
     * read again.
     * @param {string | null} accountId  Who created it (audit).
     * @returns {Promise<{ code: string, createdAt: string }>}
     */
    async createCode(accountId) {
      const url = await getTriggerUrl();
      if (!/^https:\/\//.test(url)) throw new Error('The web trigger URL is not https');
      const secret = randomSecret();
      if (secret.length < 43) throw new Error('The generated secret is too short');
      const createdAt = now().toISOString();
      await kvs.setSecret(SECRET_KEY, { secret, createdAt, createdBy: accountId });
      // Messages signed with the old secret no longer count as "connected".
      await kvs.delete(LAST_MESSAGE_KEY);
      return { code: formatConnectionCode(url, secret), createdAt };
    },

    /** Forget the code: Bitbucket's messages are refused from now on. */
    async disconnect() {
      await kvs.deleteSecret(SECRET_KEY);
      await kvs.delete(LAST_MESSAGE_KEY);
    },

    /**
     * Note that a correctly signed message just arrived.
     * @param {unknown} type  The message's type field.
     */
    async recordMessage(type) {
      const known = typeof type === 'string' && MESSAGE_TYPES.has(type) ? type : 'other';
      await kvs.set(LAST_MESSAGE_KEY, { at: now().toISOString(), type: known });
    },
  };
}

/**
 * @param {unknown} value
 * @returns {value is StoredSecret}
 */
function looksLikeSecret(value) {
  if (value === null || typeof value !== 'object') return false;
  const stored = /** @type {Record<string, unknown>} */ (value);
  return (
    typeof stored.secret === 'string' &&
    stored.secret.length >= 43 &&
    typeof stored.createdAt === 'string' &&
    (stored.createdBy === null || typeof stored.createdBy === 'string')
  );
}

/**
 * @param {unknown} value
 * @returns {value is { at: string, type: string }}
 */
function looksLikeLastMessage(value) {
  if (value === null || typeof value !== 'object') return false;
  const last = /** @type {Record<string, unknown>} */ (value);
  return typeof last.at === 'string' && !Number.isNaN(Date.parse(last.at)) && typeof last.type === 'string';
}
