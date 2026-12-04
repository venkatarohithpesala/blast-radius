// @ts-check
/**
 * Reading the event Bitbucket sends to the merge check.
 *
 * A real event looks like this (seen in `forge logs`, 4 Dec 2026):
 *   {
 *     "workspace":   { "uuid": "{7bff2d2a-...}" },
 *     "repository":  { "uuid": "{e6c572ff-...}" },
 *     "pullrequest": { "id": 1 },
 *     "trigger":     { "type": "on-code-pushed" },
 *     "context":     { ... }
 *   }
 * It has no commit hashes, so the app reads those from the Bitbucket API.
 */

/** Bitbucket UUIDs are written in braces: "{xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx}". */
const BRACED_UUID = /^\{[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}$/i;

/**
 * @typedef {Object} MergeCheckTarget
 * @property {string} workspace      Workspace UUID in braces.
 * @property {string} repository     Repository UUID in braces.
 * @property {number} pullRequestId
 * @property {string} trigger        e.g. "on-code-pushed" (for logs).
 */

/**
 * Pull the IDs we need out of the event, or return null if any is missing or
 * malformed (the caller then fails the check instead of guessing).
 *
 * @param {any} event
 * @returns {MergeCheckTarget | null}
 */
export function readMergeCheckEvent(event) {
  const workspace = event?.workspace?.uuid;
  const repository = event?.repository?.uuid;
  const pullRequestId = event?.pullrequest?.id;

  if (typeof workspace !== 'string' || !BRACED_UUID.test(workspace)) return null;
  if (typeof repository !== 'string' || !BRACED_UUID.test(repository)) return null;
  if (!Number.isSafeInteger(pullRequestId) || pullRequestId <= 0) return null;

  return {
    workspace,
    repository,
    pullRequestId,
    trigger: typeof event?.trigger?.type === 'string' ? event.trigger.type : 'unknown',
  };
}
