// @ts-check
/**
 * Reading and writing Blast Radius data in Forge Key-Value Storage.
 *
 * Keys:
 *   registry                    → the consumer registry (one document)
 *   pr:<repoUuid>:<prId>        → one PR record (see domain/pr-record.js)
 *   issue:<jiraIssueId>         → which PR record (and team) a work item belongs to,
 *                                 so the work item panel can find its data
 *
 * The real Forge client (`kvs` from @forge/kvs) is passed in, so this file is
 * unit tested with an in-memory fake. Forge storage requires the `storage:app`
 * scope in manifest.yml.
 *
 * Everything read back from storage is validated again: if stored data is ever
 * damaged or from an older format, we fail clearly instead of acting on it.
 */
import { validateRegistry, emptyRegistry } from '../domain/registry.js';
import { recordKey } from '../domain/pr-record.js';

export const REGISTRY_KEY = 'registry';

/**
 * Forge storage values must stay below 240 KiB; we stop a little earlier so a
 * save never fails half-way with a vague platform error.
 */
export const MAX_VALUE_BYTES = 200 * 1024;

/** @typedef {import('../domain/registry.js').Registry} Registry */
/** @typedef {import('../domain/pr-record.js').PrRecord} PrRecord */

/**
 * The part of the Forge KVS client we use.
 * @typedef {{ get(key: string): Promise<unknown>, set(key: string, value: unknown): Promise<void> }} KeyValueStore
 */

export class StorageError extends Error {
  /**
   * @param {'too_large'|'corrupt'} reason
   * @param {string} message
   */
  constructor(reason, message) {
    super(message);
    this.name = 'StorageError';
    this.reason = reason;
  }
}

/**
 * @param {KeyValueStore} kv
 */
export function createStores(kv) {
  return {
    /**
     * The saved registry, or an empty one if none was saved yet.
     * @returns {Promise<Registry>}
     */
    async getRegistry() {
      const stored = await kv.get(REGISTRY_KEY);
      if (stored === undefined || stored === null) return emptyRegistry();
      const { registry, errors } = validateRegistry(stored);
      if (!registry) throw new StorageError('corrupt', `Stored registry is invalid: ${errors[0]}`);
      return registry;
    },

    /**
     * Save a registry that has ALREADY been validated by validateRegistry().
     * @param {Registry} registry
     */
    async saveRegistry(registry) {
      assertSize(registry, 'The registry');
      await kv.set(REGISTRY_KEY, registry);
    },

    /**
     * @param {string} repositoryUuid
     * @param {number} pullRequestId
     * @returns {Promise<PrRecord | null>}
     */
    async getRecord(repositoryUuid, pullRequestId) {
      const stored = await kv.get(recordKey(repositoryUuid, pullRequestId));
      if (stored === undefined || stored === null) return null;
      if (!looksLikeRecord(stored)) {
        throw new StorageError('corrupt', `Stored record for PR #${pullRequestId} is invalid`);
      }
      return stored;
    },

    /**
     * @param {PrRecord} record
     */
    async saveRecord(record) {
      assertSize(record, `The record for PR #${record.pullRequestId}`);
      await kv.set(recordKey(record.repository, record.pullRequestId), record);
    },

    /**
     * Which PR record a Jira work item belongs to, or null if it isn't ours.
     * @param {string} issueId
     * @returns {Promise<IssueLink | null>}
     */
    async getIssueLink(issueId) {
      if (!ISSUE_ID.test(issueId)) return null;
      const stored = await kv.get(`issue:${issueId}`);
      if (stored === undefined || stored === null) return null;
      if (!looksLikeIssueLink(stored)) throw new StorageError('corrupt', `Stored link for work item ${issueId} is invalid`);
      return stored;
    },

    /**
     * @param {string} issueId
     * @param {IssueLink} link
     */
    async saveIssueLink(issueId, link) {
      if (!ISSUE_ID.test(issueId)) throw new StorageError('corrupt', 'Invalid work item id');
      await kv.set(`issue:${issueId}`, link);
    },
  };
}

/** Jira work item ids are digits only. */
const ISSUE_ID = /^[1-9][0-9]{0,17}$/;

/**
 * @typedef {Object} IssueLink
 * @property {string} repository        Repository UUID of the PR.
 * @property {number} pullRequestId
 * @property {string | null} consumerId  The team, or null for the provider work item.
 */

/**
 * @param {unknown} value
 * @returns {value is IssueLink}
 */
function looksLikeIssueLink(value) {
  if (value === null || typeof value !== 'object') return false;
  const link = /** @type {Record<string, unknown>} */ (value);
  return (
    typeof link.repository === 'string' &&
    Number.isSafeInteger(link.pullRequestId) &&
    (link.consumerId === null || typeof link.consumerId === 'string')
  );
}

/**
 * @param {unknown} value
 * @param {string} label
 */
function assertSize(value, label) {
  const bytes = Buffer.byteLength(JSON.stringify(value), 'utf8');
  if (bytes > MAX_VALUE_BYTES) {
    throw new StorageError('too_large', `${label} is too large to save (${Math.ceil(bytes / 1024)} KB).`);
  }
}

/**
 * A light shape check: enough to catch damaged or foreign data.
 * @param {unknown} value
 * @returns {value is PrRecord}
 */
function looksLikeRecord(value) {
  if (value === null || typeof value !== 'object') return false;
  const record = /** @type {Record<string, unknown>} */ (value);
  return (
    typeof record.repository === 'string' &&
    Number.isSafeInteger(record.pullRequestId) &&
    Array.isArray(record.teams) &&
    Array.isArray(record.history)
  );
}
