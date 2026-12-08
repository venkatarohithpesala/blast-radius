// @ts-check
/**
 * Where this Bitbucket workspace keeps its connection to Jira.
 *
 * Forge storage is separate for each installation, and a Bitbucket app is
 * installed per workspace, so every workspace has its own connection.
 * The value goes into Forge *secret* storage (encrypted, never returned by
 * queries), because the signing secret in it must stay private.
 *
 * Manifest: needs the storage:app scope.
 */
import { isTriggerUrl } from './connection-code.js';

/** The storage key (secret storage). */
export const CONNECTION_KEY = 'jira-connection';

/**
 * @typedef {Object} StoredConnection
 * @property {string} url
 * @property {string} secret
 * @property {string} savedAt         ISO time.
 * @property {string | null} savedBy  Account id of the admin who saved it.
 */

/**
 * The part of @forge/kvs we use.
 * @typedef {{
 *   getSecret(key: string): Promise<unknown>,
 *   setSecret(key: string, value: unknown): Promise<void>,
 *   deleteSecret(key: string): Promise<void>,
 * }} SecretStore
 */

/**
 * @param {SecretStore} kvs  `kvs` from @forge/kvs; an in-memory fake in tests.
 */
export function createConnectionStore(kvs) {
  return {
    /**
     * The saved connection, or null if there is none (or it is damaged,
     * which then reads as "not connected" so an admin simply saves again).
     * @returns {Promise<StoredConnection | null>}
     */
    async get() {
      const value = await kvs.getSecret(CONNECTION_KEY);
      return looksLikeConnection(value) ? value : null;
    },

    /** @param {StoredConnection} connection */
    async save(connection) {
      await kvs.setSecret(CONNECTION_KEY, connection);
    },

    async clear() {
      await kvs.deleteSecret(CONNECTION_KEY);
    },
  };
}

/**
 * The developer's own setup, from encrypted Forge variables
 * (`forge variables set --encrypt BLAST_TRIGGER_URL` / `BLAST_SHARED_SECRET`).
 * Used only when the workspace has no saved connection. Forge variables are
 * the same for EVERY installation of an environment, so they must never be
 * set in the production environment that judges and customers install:
 * there, each workspace pastes its own connection code.
 *
 * @param {Record<string, string | undefined>} [env]
 * @returns {import('./connection-code.js').JiraConnection | null}
 */
export function readAppVariables(env = process.env) {
  const url = env.BLAST_TRIGGER_URL;
  const secret = env.BLAST_SHARED_SECRET;
  return url && secret ? { url, secret } : null;
}

/**
 * The connection to use: the workspace's saved one, else the app variables.
 * @param {ReturnType<typeof createConnectionStore>} store
 * @param {Record<string, string | undefined>} [env]
 * @returns {Promise<import('./connection-code.js').JiraConnection | null>}
 */
export async function currentConnection(store, env = process.env) {
  const stored = await store.get();
  return stored ? { url: stored.url, secret: stored.secret } : readAppVariables(env);
}

/**
 * @param {unknown} value
 * @returns {value is StoredConnection}
 */
function looksLikeConnection(value) {
  if (value === null || typeof value !== 'object') return false;
  const stored = /** @type {Record<string, unknown>} */ (value);
  return (
    typeof stored.url === 'string' &&
    isTriggerUrl(stored.url) &&
    typeof stored.secret === 'string' &&
    stored.secret.length > 0 &&
    typeof stored.savedAt === 'string' &&
    (stored.savedBy === null || typeof stored.savedBy === 'string')
  );
}
