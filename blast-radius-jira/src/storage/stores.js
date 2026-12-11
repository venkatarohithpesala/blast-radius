// @ts-check
/**
 * Reading and writing Blast Radius data in Forge Key-Value Storage.
 *
 * Keys:
 *   registry                    → the consumer registry (one document)
 *   pr:<repoUuid>:<prId>        → one PR record (see domain/pr-record.js)
 *   issue:<jiraIssueId>         → which PR record (and team) a work item belongs to,
 *                                 so the work item panel can find its data
 *   reminder:<repoUuid>:<prId>:<teamId>
 *                               → how many reminders a team got for its current
 *                                 changes (see reminders/reminders.js). Kept apart
 *                                 from the PR record, so the daily reminder job
 *                                 never rewrites a record (and can never undo an
 *                                 acknowledgement saved at the same moment).
 *   sample:last-pull-request    → the highest sample PR number ever used by the
 *                                 admin page's "Try it" tab. Kept on reset, so a
 *                                 number is never reused (see demo/demo-actions.js).
 *
 * The real Forge client (`kvs` from @forge/kvs) is passed in, so this file is
 * unit tested with an in-memory fake. Forge storage requires the `storage:app`
 * scope in manifest.yml.
 *
 * Everything read back from storage is validated again: if stored data is ever
 * damaged or from an older format, we fail clearly instead of acting on it.
 */
import { WhereConditions } from '@forge/kvs';
import { validateRegistry, emptyRegistry } from '../domain/registry.js';
import { recordKey } from '../domain/pr-record.js';

export const REGISTRY_KEY = 'registry';
/** See the key list above. */
const LAST_SAMPLE_PR_KEY = 'sample:last-pull-request';
/** All PR record keys start with this (see recordKey). */
const RECORD_PREFIX = 'pr:';
/** All reminder count keys start with this (see reminderKey). */
const REMINDER_PREFIX = 'reminder:';
/** Forge KVS returns at most 100 entries per query page. */
const PAGE_SIZE = 100;
/** Upper bound on records read by listRecords, to keep tool calls fast. */
export const MAX_LISTED_RECORDS = 500;

/**
 * Forge storage values must stay below 240 KiB; we stop a little earlier so a
 * save never fails half-way with a vague platform error.
 */
export const MAX_VALUE_BYTES = 200 * 1024;

/** @typedef {import('../domain/registry.js').Registry} Registry */
/** @typedef {import('../domain/pr-record.js').PrRecord} PrRecord */

/**
 * A key-prefix query, shaped like @forge/kvs's query builder.
 * @typedef {{
 *   where(field: 'key', condition: unknown): KeyQuery,
 *   limit(limit: number): KeyQuery,
 *   cursor(cursor: string): KeyQuery,
 *   getMany(): Promise<{ results: Array<{ key: string, value: any }>, nextCursor?: string }>,
 * }} KeyQuery
 */

/**
 * The part of the Forge KVS client we use.
 * @typedef {{
 *   get(key: string): Promise<unknown>,
 *   set(key: string, value: unknown): Promise<void>,
 *   delete(key: string): Promise<void>,
 *   query(): KeyQuery,
 * }} KeyValueStore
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
     * The highest sample pull request number ever used (0 if none).
     * @returns {Promise<number>}
     */
    async getLastSamplePullRequest() {
      const stored = await kv.get(LAST_SAMPLE_PR_KEY);
      return Number.isSafeInteger(stored) && /** @type {number} */ (stored) > 0 ? /** @type {number} */ (stored) : 0;
    },

    /** @param {number} pullRequestId */
    async saveLastSamplePullRequest(pullRequestId) {
      await kv.set(LAST_SAMPLE_PR_KEY, pullRequestId);
    },

    /**
     * Remove a PR record (used only to reset the admin page's sample data).
     * Deleting a record that doesn't exist is fine.
     * @param {string} repositoryUuid
     * @param {number} pullRequestId
     */
    async deleteRecord(repositoryUuid, pullRequestId) {
      await kv.delete(recordKey(repositoryUuid, pullRequestId));
    },

    /**
     * All stored PR records, newest first (used by the Rovo / MCP tools).
     * Reads at most `max` records (100 per page); damaged entries are skipped.
     * @param {number} [max]
     * @returns {Promise<PrRecord[]>}
     */
    async listRecords(max = MAX_LISTED_RECORDS) {
      /** @type {PrRecord[]} */
      const records = [];
      /** @type {string | undefined} */
      let cursor;
      do {
        let query = kv.query().where('key', WhereConditions.beginsWith(`${RECORD_PREFIX}`)).limit(PAGE_SIZE);
        if (cursor) query = query.cursor(cursor);
        const page = await query.getMany();
        for (const { value } of page.results) {
          if (looksLikeRecord(value)) records.push(value);
        }
        cursor = page.nextCursor;
      } while (cursor && records.length < max);
      // Sort first, then cut: the newest records are the ones worth keeping.
      return records.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, max);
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

    /**
     * Forget which PR record a work item belongs to (sample reset only).
     * Its Blast Radius panel then shows nothing.
     * @param {string} issueId
     */
    async deleteIssueLink(issueId) {
      if (!ISSUE_ID.test(issueId)) return;
      await kv.delete(`issue:${issueId}`);
    },

    /**
     * The reminders a team has had for a PR, or null if none yet.
     * Damaged entries count as "none yet" (worst case: one extra reminder).
     * @param {string} repositoryUuid
     * @param {number} pullRequestId
     * @param {string} consumerId
     * @returns {Promise<ReminderState | null>}
     */
    async getReminder(repositoryUuid, pullRequestId, consumerId) {
      const stored = await kv.get(reminderKey(repositoryUuid, pullRequestId, consumerId));
      return looksLikeReminder(stored) ? stored : null;
    },

    /**
     * @param {string} repositoryUuid
     * @param {number} pullRequestId
     * @param {string} consumerId
     * @param {ReminderState} state
     */
    async saveReminder(repositoryUuid, pullRequestId, consumerId, state) {
      await kv.set(reminderKey(repositoryUuid, pullRequestId, consumerId), state);
    },

    /**
     * Remove a team's reminder count (sample reset only).
     * @param {string} repositoryUuid
     * @param {number} pullRequestId
     * @param {string} consumerId
     */
    async deleteReminder(repositoryUuid, pullRequestId, consumerId) {
      await kv.delete(reminderKey(repositoryUuid, pullRequestId, consumerId));
    },

    /**
     * Every stored reminder count, by storage key (for the dashboard).
     * Reads at most `max` entries; damaged entries are skipped.
     * @param {number} [max]
     * @returns {Promise<Map<string, ReminderState>>}
     */
    async listReminders(max = MAX_LISTED_RECORDS) {
      /** @type {Map<string, ReminderState>} */
      const reminders = new Map();
      /** @type {string | undefined} */
      let cursor;
      do {
        let query = kv.query().where('key', WhereConditions.beginsWith(REMINDER_PREFIX)).limit(PAGE_SIZE);
        if (cursor) query = query.cursor(cursor);
        const page = await query.getMany();
        for (const { key, value } of page.results) {
          if (looksLikeReminder(value)) reminders.set(key, value);
        }
        cursor = page.nextCursor;
      } while (cursor && reminders.size < max);
      return reminders;
    },
  };
}

/**
 * @typedef {Object} ReminderState
 * @property {string} fingerprint  The team's changes the reminders were about.
 * @property {number} sent         Reminders sent for those changes.
 * @property {string} lastAt       When the last one was sent (ISO).
 */

/**
 * @param {string} repositoryUuid
 * @param {number} pullRequestId
 * @param {string} consumerId  A registry id: lower-case letters, digits and "-".
 */
export function reminderKey(repositoryUuid, pullRequestId, consumerId) {
  return `${REMINDER_PREFIX}${repositoryUuid.replace(/[{}]/g, '')}:${pullRequestId}:${consumerId}`;
}

/**
 * @param {unknown} value
 * @returns {value is ReminderState}
 */
function looksLikeReminder(value) {
  if (value === null || typeof value !== 'object') return false;
  const state = /** @type {Record<string, unknown>} */ (value);
  return (
    typeof state.fingerprint === 'string' &&
    Number.isSafeInteger(state.sent) &&
    typeof state.lastAt === 'string' &&
    !Number.isNaN(Date.parse(state.lastAt))
  );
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
