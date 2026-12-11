// @ts-check
/**
 * What happens when a pull request is checked or closed: the core of Blast
 * Radius, with no transport around it.
 *
 * Two callers use exactly this code:
 *   - the "blast-ingest" web trigger (src/webtrigger/handle-ingest.js), after it
 *     has verified Bitbucket's signature and validated the payload;
 *   - the admin page's "Try it" tab (src/demo/demo-actions.js), which builds the
 *     same payload from a sample contract the admin edits.
 * Keeping one code path means the demo shows the real behaviour, not a copy.
 *
 * runCheck(payload):
 *   1. load the registry, find affected teams        (domain/impact.js)
 *   2. merge into this PR's stored record and save   (domain/pr-record.js)
 *   3. create missing Jira work items, save their keys (work-items/sync-work-items.js)
 *   4. return { verdict, message, affectedTeams, ... } (domain/verdict.js)
 *
 * closePullRequest(payload): mark the record merged or declined, and comment on
 * the work items so each team knows what that means for them.
 *
 * Step 3 never decides the verdict: if Jira is down, the work items are created
 * on a later check and the PR stays blocked until teams acknowledge.
 *
 * Both functions throw on storage errors; the caller decides what the person
 * (or Bitbucket) sees. Every dependency is passed in, so it is fully unit tested.
 */
import { findAffectedTeams } from '../domain/impact.js';
import { reconcileRecord, applyIssueKeys, markClosed } from '../domain/pr-record.js';
import { mergedEarlyComment, declinedComment, providerClosedComment } from '../work-items/content.js';
import { buildVerdict } from '../domain/verdict.js';
import { needsWorkItems } from '../work-items/sync-work-items.js';

/** @typedef {ReturnType<typeof import('../storage/stores.js').createStores>} Stores */
/** @typedef {import('../domain/pr-record.js').PrRecord} PrRecord */
/** @typedef {import('../domain/payload.js').IngestPayload} IngestPayload */
/** @typedef {import('../domain/payload.js').ClosedPayload} ClosedPayload */
/** @typedef {(record: PrRecord) => Promise<import('../work-items/sync-work-items.js').SyncResult>} WorkItemSync */
/** @typedef {ReturnType<typeof buildVerdict>} Verdict */

/**
 * @typedef {{
 *   info(event: string, fields?: Record<string, unknown>): void,
 *   warn(event: string, fields?: Record<string, unknown>): void,
 *   error(event: string, fields?: Record<string, unknown>): void,
 * }} Logger
 */

/**
 * @param {Object} deps
 * @param {Stores} deps.stores
 * @param {() => Date} deps.now
 * @param {Logger} deps.logger
 * @param {WorkItemSync | null} [deps.syncWorkItems]  Creates Jira work items; null = don't.
 * @param {{ addComment(issueId: string, body: object): Promise<void> } | null} [deps.jira]
 *        Posts the "merged / declined" comments; null = don't.
 * @param {string} [deps.source]  Added to log lines (e.g. "demo"), so logs show where a check came from.
 */
export function createCheckProcessor({ stores, now, logger, syncWorkItems = null, jira = null, source }) {
  /** Extra log fields: only `source`, and only when one was given. */
  const tag = source ? { source } : {};

  return {
    /**
     * Check a pull request's breaking changes and decide the verdict.
     * @param {IngestPayload} payload  Already validated (domain/payload.js).
     * @returns {Promise<{ verdict: Verdict, record: PrRecord }>}
     */
    async runCheck(payload) {
      const registry = await stores.getRegistry();
      const impact = findAffectedTeams(registry, payload.repositoryName, payload.breakingChanges);
      const existing = await stores.getRecord(payload.repository, payload.pullRequestId);
      let record = reconcileRecord(existing, payload, impact, now());
      await stores.saveRecord(record);

      if (syncWorkItems && needsWorkItems(record)) {
        record = await addWorkItems(record);
      }

      const verdict = buildVerdict(record);
      logger.info('ingest.verdict', {
        repositoryName: payload.repositoryName,
        pullRequestId: payload.pullRequestId,
        breakingChanges: payload.totalBreakingChanges,
        affectedTeams: verdict.affectedTeams,
        verdict: verdict.verdict,
        ...tag,
      });
      return { verdict, record };
    },

    /**
     * A pull request was merged or declined. Never changes a verdict (Bitbucket
     * no longer asks for one); it updates the record and informs the teams.
     * Receiving the same event twice changes nothing and posts nothing.
     * @param {ClosedPayload} payload  Already validated (domain/payload.js).
     * @returns {Promise<{ tracked: boolean, record: PrRecord | null }>}
     */
    async closePullRequest(payload) {
      const ids = { pullRequestId: payload.pullRequestId, state: payload.state, ...tag };
      const existing = await stores.getRecord(payload.repository, payload.pullRequestId);
      if (!existing) {
        // A PR without breaking changes in a registered contract: nothing to record.
        logger.info('closed.not_tracked', ids);
        return { tracked: false, record: null };
      }
      const { record, changed, unacknowledged } = markClosed(existing, payload.state, payload.closedAt, now());
      if (!changed) {
        logger.info('closed.already_recorded', { ...ids, repositoryName: existing.repositoryName });
        return { tracked: true, record: existing };
      }
      await stores.saveRecord(record);
      logger.info('closed.recorded', {
        ...ids,
        repositoryName: record.repositoryName,
        mergedBeforeAcknowledgement: record.closedWithoutAcknowledgement ?? [],
      });
      await postClosedComments(record, unacknowledged);
      return { tracked: true, record };
    },
  };

  /**
   * Best effort: the record is already saved, so a failed comment is only logged.
   *   merged early → a warning on each team that had not acknowledged;
   *   declined     → "nothing to migrate" on each affected team's work item;
   *   always       → the outcome on the provider work item.
   * @param {PrRecord} record
   * @param {import('../domain/pr-record.js').TeamState[]} unacknowledged
   */
  async function postClosedComments(record, unacknowledged) {
    if (!jira) return;
    /** @type {Array<{ issueId: string | null | undefined, body: object }>} */
    const comments = [];
    if (record.state === 'merged') {
      for (const team of unacknowledged) comments.push({ issueId: team.issueId, body: mergedEarlyComment(record, team) });
    } else {
      for (const team of record.teams.filter((t) => t.active)) comments.push({ issueId: team.issueId, body: declinedComment(record) });
    }
    comments.push({ issueId: record.providerIssueId, body: providerClosedComment(record) });

    for (const { issueId, body } of comments) {
      if (!issueId) continue;
      try {
        await jira.addComment(issueId, body);
      } catch (error) {
        logger.warn('closed.comment_failed', {
          pullRequestId: record.pullRequestId,
          issueId,
          errorMessage: error instanceof Error ? error.message : String(error),
          ...tag,
        });
      }
    }
  }

  /**
   * Create missing work items and save their keys. Never throws: on any
   * failure the record is returned as it was, and the next check retries.
   * @param {PrRecord} record
   * @returns {Promise<PrRecord>}
   */
  async function addWorkItems(record) {
    const ids = { repositoryName: record.repositoryName, pullRequestId: record.pullRequestId, ...tag };
    try {
      const { assigned } = await /** @type {WorkItemSync} */ (syncWorkItems)(record);
      if (assigned.length === 0) return record;
      // Re-read first: an owner may have acknowledged while we were talking to Jira.
      const latest = (await stores.getRecord(record.repository, record.pullRequestId)) ?? record;
      const updated = applyIssueKeys(latest, assigned, now());
      await stores.saveRecord(updated);
      // Let each work item's panel find this record.
      for (const { consumerId, issueId } of assigned) {
        if (issueId) {
          await stores.saveIssueLink(issueId, { repository: updated.repository, pullRequestId: updated.pullRequestId, consumerId });
        }
      }
      return updated;
    } catch (error) {
      logger.error('workitems.save_failed', {
        ...ids,
        errorName: error instanceof Error ? error.name : typeof error,
        errorMessage: error instanceof Error ? error.message : String(error),
      });
      return record;
    }
  }
}
