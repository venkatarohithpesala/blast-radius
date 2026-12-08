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
 * The same web trigger also receives "pull request closed" messages (type
 * "pull_request_closed"), sent when a PR is merged or declined: the record is
 * marked closed, and comments tell the affected teams what that means for them.
 *
 * And "connection test" messages (type "connection_test"), sent by the
 * Bitbucket app's settings page when a workspace admin pastes a connection
 * code: we reply with the APIs this site watches. The signature check is the
 * real test; see src/connection/connection.js.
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
import { validatePayload, validateClosedPayload, CLOSED_TYPE } from '../domain/payload.js';
import { findAffectedTeams } from '../domain/impact.js';
import { reconcileRecord, applyIssueKeys, markClosed } from '../domain/pr-record.js';
import { mergedEarlyComment, declinedComment, providerClosedComment } from '../work-items/content.js';
import { buildVerdict } from '../domain/verdict.js';
import { needsWorkItems } from '../work-items/sync-work-items.js';

/** Message type sent by the Bitbucket settings page (Bitbucket: jira-client.js). */
export const CONNECTION_TEST_TYPE = 'connection_test';
/** The connection test lists at most this many APIs. */
const MAX_APIS_IN_TEST_REPLY = 50;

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
 * @param {string | undefined} [deps.secret]   A fixed signing secret (tests).
 * @param {() => Promise<string | undefined>} [deps.getSecret]
 *        Reads the signing secret on each request (Forge: this site's connection
 *        code secret, else BLAST_SHARED_SECRET). Takes precedence over `secret`.
 * @param {{ recordMessage(type: unknown): Promise<void> } | null} [deps.connection]
 *        Notes each verified message, for the admin page's connection status.
 * @param {Stores} deps.stores
 * @param {() => Date} deps.now
 * @param {Logger} deps.logger
 * @param {WorkItemSync | null} [deps.syncWorkItems]  Creates Jira work items; null = don't.
 * @param {{ addComment(issueId: string, body: object): Promise<void> } | null} [deps.jira]
 *        Posts the "merged / declined" comments; null = don't.
 * @returns {(event: any) => Promise<WebTriggerResponse>}
 */
export function createIngestHandler({ secret: fixedSecret, getSecret, connection = null, stores, now, logger, syncWorkItems = null, jira = null }) {
  return async function handleIngest(event) {
    let secret;
    try {
      secret = getSecret ? await getSecret() : fixedSecret;
    } catch (error) {
      logger.error('ingest.secret_read_failed', { errorName: error instanceof Error ? error.name : typeof error });
      return reply(500, { error: 'internal_error' });
    }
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

    await noteMessage(json?.type ?? 'pull_request_check');
    if (json?.type === CONNECTION_TEST_TYPE) return handleConnectionTest(json);
    if (json?.type === CLOSED_TYPE) return handleClosed(json);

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
   * Best effort: a failure to note the message must never fail the check.
   * @param {unknown} type
   */
  async function noteMessage(type) {
    if (!connection) return;
    try {
      await connection.recordMessage(type);
    } catch (error) {
      logger.warn('ingest.record_message_failed', { errorName: error instanceof Error ? error.name : typeof error });
    }
  }

  /**
   * The Bitbucket settings page testing a pasted connection code. Reaching
   * this point means the signature (so the code's secret) is right. Reply with
   * the APIs this site watches, so the admin sees what they connected to.
   * @param {any} json
   * @returns {Promise<WebTriggerResponse>}
   */
  async function handleConnectionTest(json) {
    if (json.schemaVersion !== 1) {
      logger.warn('connection_test.invalid_payload');
      return reply(400, { error: 'invalid_payload' });
    }
    try {
      const registry = await stores.getRegistry();
      const apis = registry.apis.slice(0, MAX_APIS_IN_TEST_REPLY).map((api) => ({ name: api.name, repository: api.repository }));
      logger.info('connection_test.ok', { apis: apis.length });
      return reply(200, { ok: true, apis });
    } catch (error) {
      logger.error('connection_test.failed', {
        errorName: error instanceof Error ? error.name : typeof error,
        errorMessage: error instanceof Error ? error.message : String(error),
      });
      return reply(500, { error: 'internal_error' });
    }
  }

  /**
   * A pull request was merged or declined. Never changes a verdict (Bitbucket
   * no longer asks for one); it updates the record and informs the teams.
   * Receiving the same event twice changes nothing and posts nothing.
   * @param {unknown} json
   * @returns {Promise<WebTriggerResponse>}
   */
  async function handleClosed(json) {
    const { payload, errors } = validateClosedPayload(json);
    if (!payload) {
      logger.warn('closed.invalid_payload', { errors: errors.slice(0, 10) });
      return reply(400, { error: 'invalid_payload' });
    }
    const ids = { pullRequestId: payload.pullRequestId, state: payload.state };
    try {
      const existing = await stores.getRecord(payload.repository, payload.pullRequestId);
      if (!existing) {
        // A PR without breaking changes in a registered contract: nothing to record.
        logger.info('closed.not_tracked', ids);
        return reply(200, { ok: true, tracked: false });
      }
      const { record, changed, unacknowledged } = markClosed(existing, payload.state, payload.closedAt, now());
      if (!changed) {
        logger.info('closed.already_recorded', { ...ids, repositoryName: existing.repositoryName });
        return reply(200, { ok: true, tracked: true });
      }
      await stores.saveRecord(record);
      logger.info('closed.recorded', {
        ...ids,
        repositoryName: record.repositoryName,
        mergedBeforeAcknowledgement: record.closedWithoutAcknowledgement ?? [],
      });
      await postClosedComments(record, unacknowledged);
      return reply(200, { ok: true, tracked: true });
    } catch (error) {
      logger.error('closed.failed', {
        ...ids,
        errorName: error instanceof Error ? error.name : typeof error,
        errorMessage: error instanceof Error ? error.message : String(error),
      });
      return reply(500, { error: 'internal_error' });
    }
  }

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
