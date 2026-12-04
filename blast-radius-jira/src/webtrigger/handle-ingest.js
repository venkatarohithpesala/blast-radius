// @ts-check
/**
 * The "blast-ingest" web trigger: the Bitbucket app reports a PR's breaking
 * changes, and we reply with the verdict for the merge check.
 *
 *   1. verify the signature            (src/webtrigger/signature.js)
 *   2. validate the payload            (domain/payload.js)
 *   3. load the registry, find affected teams        (domain/impact.js)
 *   4. merge into this PR's stored record and save   (domain/pr-record.js)
 *   5. reply { verdict, message, affectedTeams }     (domain/verdict.js)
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
import { reconcileRecord } from '../domain/pr-record.js';
import { buildVerdict } from '../domain/verdict.js';

/** @typedef {ReturnType<typeof import('../storage/stores.js').createStores>} Stores */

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
 * @returns {(event: any) => Promise<WebTriggerResponse>}
 */
export function createIngestHandler({ secret, stores, now, logger }) {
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
      const record = reconcileRecord(existing, payload, impact, now());
      await stores.saveRecord(record);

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
