// @ts-check
/**
 * The "blast-ingest" web trigger: the Bitbucket app reports a PR's breaking
 * changes, and we reply with the verdict for the merge check.
 *
 *   1. verify the signature            (src/webtrigger/signature.js)
 *   2. validate the payload            (domain/payload.js)
 *   3. load the registry, find affected teams        (domain/impact.js)
 *   4. merge into this PR's stored record and save   (domain/pr-record.js)
 *   5. create missing Jira work items, save their keys (work-items/sync-work-items.js)
 *   6. reply { verdict, message, affectedTeams }     (domain/verdict.js)
 *
 * Step 5 never decides the verdict: if Jira is down, the work items are created
 * on a later check and the PR stays blocked until teams acknowledge.
 *
 * Every dependency (secret, storage, clock, logger) is passed in, so the whole
 * handler is unit tested. src/ingest.js wires in the real Forge versions.
 *
 * Errors never leak details to the caller: the Bitbucket app only needs to know
 * it failed (it then fails the merge check closed). Details go to the logs.
 */
import { getHeader, verifySignature } from './signature.js';
import { validatePayload } from '../domain/payload.js';
import { findAffectedTeams } from '../domain/impact.js';
import { reconcileRecord, applyIssueKeys } from '../domain/pr-record.js';
import { buildVerdict } from '../domain/verdict.js';
import { needsWorkItems } from '../work-items/sync-work-items.js';

/** @typedef {ReturnType<typeof import('../storage/stores.js').createStores>} Stores */
/** @typedef {import('../domain/pr-record.js').PrRecord} PrRecord */
/** @typedef {(record: PrRecord) => Promise<import('../work-items/sync-work-items.js').SyncResult>} WorkItemSync */

/**
 * @typedef {{
 *   info(event: string, fields?: Record<string, unknown>): void,
 *   warn(event: string, fields?: Record<string, unknown>): void,
 *   error(event: string, fields?: Record<string, unknown>): void,
 * }} Logger
 */

/**
 * @typedef {{ statusCode: number, headers: Record<string, string[]>, body: string }} WebTriggerResponse
 */

/**
 * @param {Object} deps
 * @param {string | undefined} deps.secret   BLAST_SHARED_SECRET.
 * @param {Stores} deps.stores
 * @param {() => Date} deps.now
 * @param {Logger} deps.logger
 * @param {WorkItemSync | null} [deps.syncWorkItems]  Creates Jira work items; null = don't.
 * @returns {(event: any) => Promise<WebTriggerResponse>}
 */
export function createIngestHandler({ secret, stores, now, logger, syncWorkItems = null }) {
  return async function handleIngest(event) {
    if (!secret) {
      logger.error('ingest.not_configured');
      return reply(500, { error: 'server_not_configured' });
    }

    const body = typeof event?.body === 'string' ? event.body : '';
    const check = verifySignature({
      body,
      timestamp: getHeader(event, 'x-blast-timestamp'),
      signature: getHeader(event, 'x-blast-signature'),
      secret,
      nowSeconds: Math.floor(now().getTime() / 1000),
    });
    if (check !== 'ok') {
      logger.warn('ingest.rejected', { reason: check });
      return reply(401, { error: check });
    }

    let json;
    try {
      json = JSON.parse(body);
    } catch {
      logger.warn('ingest.invalid_json');
      return reply(400, { error: 'invalid_json' });
    }

    const { payload, errors } = validatePayload(json);
    if (!payload) {
      logger.warn('ingest.invalid_payload', { errors: errors.slice(0, 10) });
      return reply(400, { error: 'invalid_payload' });
    }
    const ids = { repositoryName: payload.repositoryName, pullRequestId: payload.pullRequestId };

    try {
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
        ...ids,
        breakingChanges: payload.totalBreakingChanges,
        affectedTeams: verdict.affectedTeams,
        verdict: verdict.verdict,
      });
      return reply(200, verdict);
    } catch (error) {
      logger.error('ingest.failed', {
        ...ids,
        errorName: error instanceof Error ? error.name : typeof error,
        errorMessage: error instanceof Error ? error.message : String(error),
      });
      return reply(500, { error: 'internal_error' });
    }
  };

  /**
   * Create missing work items and save their keys. Never throws: on any
   * failure the record is returned as it was, and the next check retries.
   * @param {PrRecord} record
   * @returns {Promise<PrRecord>}
   */
  async function addWorkItems(record) {
    const ids = { repositoryName: record.repositoryName, pullRequestId: record.pullRequestId };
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

/**
 * @param {number} statusCode
 * @param {unknown} data
 * @returns {WebTriggerResponse}
 */
function reply(statusCode, data) {
  return {
    statusCode,
    headers: { 'Content-Type': ['application/json'] },
    body: JSON.stringify(data),
  };
}
