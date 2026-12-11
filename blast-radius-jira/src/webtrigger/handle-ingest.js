// @ts-check
/**
 * The "blast-ingest" web trigger: the Bitbucket app reports a PR's breaking
 * changes, and we reply with the verdict for the merge check.
 *
 *   1. verify the signature            (src/webtrigger/signature.js)
 *   2. validate the payload            (domain/payload.js)
 *   3. hand it to the check processor  (checks/check-processor.js): affected
 *      teams, the stored PR record, Jira work items and the verdict
 *   4. reply { verdict, message, affectedTeams }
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
 * The admin page's "Try it" tab runs the same check processor on a sample
 * contract, so the demo and real pull requests share one code path.
 *
 * Every dependency (secret, storage, clock, logger) is passed in, so the whole
 * handler is unit tested. src/ingest.js wires in the real Forge versions.
 *
 * Errors never leak details to the caller: the Bitbucket app only needs to know
 * it failed (it then fails the merge check closed). Details go to the logs.
 */
import { getHeader, verifySignature } from './signature.js';
import { validatePayload, validateClosedPayload, CLOSED_TYPE } from '../domain/payload.js';
import { createCheckProcessor } from '../checks/check-processor.js';
import { SAMPLE_API_ID } from '../demo/sample-data.js';

/** Message type sent by the Bitbucket settings page (Bitbucket: jira-client.js). */
export const CONNECTION_TEST_TYPE = 'connection_test';
/** The connection test lists at most this many APIs. */
const MAX_APIS_IN_TEST_REPLY = 50;

/** @typedef {ReturnType<typeof import('../storage/stores.js').createStores>} Stores */
/** @typedef {import('../checks/check-processor.js').WorkItemSync} WorkItemSync */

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
  const checks = createCheckProcessor({ stores, now, logger, syncWorkItems, jira });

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
    try {
      const { verdict } = await checks.runCheck(payload);
      return reply(200, verdict);
    } catch (error) {
      logger.error('ingest.failed', {
        repositoryName: payload.repositoryName,
        pullRequestId: payload.pullRequestId,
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
      // The Try it sample is not a Bitbucket repository, so Bitbucket is not told about it.
      const apis = registry.apis
        .filter((api) => api.id !== SAMPLE_API_ID)
        .slice(0, MAX_APIS_IN_TEST_REPLY)
        .map((api) => ({ name: api.name, repository: api.repository }));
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
   * A pull request was merged or declined (see checks/check-processor.js).
   * @param {unknown} json
   * @returns {Promise<WebTriggerResponse>}
   */
  async function handleClosed(json) {
    const { payload, errors } = validateClosedPayload(json);
    if (!payload) {
      logger.warn('closed.invalid_payload', { errors: errors.slice(0, 10) });
      return reply(400, { error: 'invalid_payload' });
    }
    try {
      const { tracked } = await checks.closePullRequest(payload);
      return reply(200, { ok: true, tracked });
    } catch (error) {
      logger.error('closed.failed', {
        pullRequestId: payload.pullRequestId,
        state: payload.state,
        errorName: error instanceof Error ? error.name : typeof error,
        errorMessage: error instanceof Error ? error.message : String(error),
      });
      return reply(500, { error: 'internal_error' });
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
