// @ts-check
/**
 * When a pull request is merged or declined, tell the Blast Radius Jira app.
 *
 * Bitbucket sends the app an event (manifest: trigger module, events
 * avi:bitbucket:fulfilled:pullrequest = merged, avi:bitbucket:rejected:pullrequest
 * = declined). We send Jira a small signed message through the same web
 * trigger the merge check uses:
 *
 *   { schemaVersion: 1, type: "pull_request_closed", workspace, repository,
 *     pullRequestId, state: "merged" | "declined", closedAt }
 *
 * Jira then marks the PR closed: it stops counting it as blocking, stops the
 * reminders, and warns any team that had not acknowledged a merged PR.
 *
 * Events arrive for every pull request in the workspace; Jira simply answers
 * "not tracked" for PRs without breaking changes in a registered contract.
 *
 * Nothing here can block anyone: failures are only logged. If Jira can't be
 * reached, the PR is treated as abandoned after 14 quiet days instead.
 */

/** Bitbucket UUIDs are written in braces: "{xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx}". */
const BRACED_UUID = /^\{[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}$/i;

/** Event name → what happened to the pull request. */
export const CLOSED_EVENTS = Object.freeze({
  'avi:bitbucket:fulfilled:pullrequest': 'merged',
  'avi:bitbucket:rejected:pullrequest': 'declined',
});

/**
 * @typedef {Object} ClosedPullRequest
 * @property {string} workspace      Workspace UUID in braces.
 * @property {string} repository     Repository UUID in braces.
 * @property {number} pullRequestId
 * @property {'merged' | 'declined'} state
 * @property {string} closedAt       ISO time from the event (or now, if it has none).
 */

/**
 * Read a merged / declined event, or return null if it isn't one we understand.
 *
 * Example event (Forge docs, Bitbucket pull request events):
 *   { eventType: "avi:bitbucket:fulfilled:pullrequest", timestamp: "2026-…Z",
 *     workspace: { uuid: "{…}" }, repository: { uuid: "{…}", slug: "payments-api" },
 *     pullrequest: { id: 3, state: "MERGED", … } }
 *
 * @param {any} event
 * @param {Date} now
 * @returns {ClosedPullRequest | null}
 */
export function readPullRequestClosedEvent(event, now) {
  const workspace = event?.workspace?.uuid;
  const repository = event?.repository?.uuid;
  const pullRequestId = event?.pullrequest?.id;
  const state = closedState(event);

  if (!state) return null;
  if (typeof workspace !== 'string' || !BRACED_UUID.test(workspace)) return null;
  if (typeof repository !== 'string' || !BRACED_UUID.test(repository)) return null;
  if (!Number.isSafeInteger(pullRequestId) || pullRequestId <= 0) return null;

  const stamp = typeof event?.timestamp === 'string' ? new Date(event.timestamp) : null;
  const closedAt = stamp && !Number.isNaN(stamp.getTime()) ? stamp : now;
  return { workspace, repository, pullRequestId, state, closedAt: closedAt.toISOString() };
}

/**
 * The event name decides; the pull request's own state is a fallback.
 * @param {any} event
 * @returns {'merged' | 'declined' | null}
 */
function closedState(event) {
  const byEvent = /** @type {Record<string, 'merged' | 'declined'>} */ (CLOSED_EVENTS)[event?.eventType];
  if (byEvent) return byEvent;
  if (event?.pullrequest?.state === 'MERGED') return 'merged';
  if (event?.pullrequest?.state === 'DECLINED') return 'declined';
  return null;
}

/**
 * @param {Object} deps
 * @param {{ reportPullRequestClosed(payload: Record<string, unknown>): Promise<{ tracked: boolean }> } | null} deps.jira
 *        null when the app isn't configured.
 * @param {import('./merge-check.js').Logger} deps.logger
 * @param {() => Date} [deps.now]
 * @returns {(event: unknown) => Promise<void>}
 */
export function createPullRequestClosedHandler({ jira, logger, now = () => new Date() }) {
  return async function onPullRequestClosed(event) {
    const closed = readPullRequestClosedEvent(event, now());
    if (!closed) {
      const anyEvent = /** @type {any} */ (event);
      logger.warn('pr_closed.invalid_event', { eventType: typeof anyEvent?.eventType === 'string' ? anyEvent.eventType : null });
      return;
    }
    const ids = { repository: closed.repository, pullRequestId: closed.pullRequestId, state: closed.state };

    if (!jira) {
      logger.error('pr_closed.not_configured', ids);
      return;
    }
    try {
      const { tracked } = await jira.reportPullRequestClosed({ schemaVersion: 1, type: 'pull_request_closed', ...closed });
      logger.info('pr_closed.reported', { ...ids, tracked });
    } catch (error) {
      const details = /** @type {{ reason?: string, status?: number }} */ (error ?? {});
      logger.error('pr_closed.failed', {
        ...ids,
        reason: details.reason ?? (error instanceof Error ? error.name : typeof error),
        status: details.status ?? null,
      });
    }
  };
}
