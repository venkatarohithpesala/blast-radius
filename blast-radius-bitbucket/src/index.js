/**
 * Forge entry points (manifest: function handlers):
 *   index.run                  – the Blast Radius merge check
 *   index.onPullRequestClosed  – a pull request was merged or declined
 * (The workspace settings page has its own entry point: src/settings.js.)
 *
 * This file only connects real Forge services to the tested logic in
 * ./merge-check.js. Keep it small: anything with logic belongs elsewhere.
 *
 * Where Jira is: each workspace saves its own connection (web trigger URL +
 * signing secret) on the settings page, in Forge secret storage. The Forge
 * variables BLAST_TRIGGER_URL / BLAST_SHARED_SECRET are only a fallback for
 * the developer's own site (see src/connection/connection-store.js).
 */
import api, { fetch, assumeTrustedRoute } from '@forge/api';
import { kvs } from '@forge/kvs';

import { createBitbucketClient } from './bitbucket/bitbucket-client.js';
import { createJiraClient } from './jira/jira-client.js';
import { createMergeCheck } from './merge-check.js';
import { createPullRequestClosedHandler } from './pull-request-closed.js';
import { createConnectionStore, currentConnection } from './connection/connection-store.js';

/**
 * Logs one JSON line per event so `forge logs` is easy to search.
 * @param {'log'|'warn'|'error'} level
 */
const logAt =
  (level) =>
  /** @param {string} event @param {Record<string, unknown>} [fields] */
  (event, fields = {}) =>
    console[level](JSON.stringify({ event, ...fields }));
const logger = { info: logAt('log'), warn: logAt('warn'), error: logAt('error') };

/**
 * Bitbucket calls are made as the app (not as a user): merge checks run on
 * pushes, when there's no user session. The client encodes every value it puts
 * into a path, which is why assumeTrustedRoute is safe here.
 */
const bitbucket = createBitbucketClient((path, init) =>
  api.asApp().requestBitbucket(assumeTrustedRoute(path), init),
);

const connections = createConnectionStore(kvs);

/**
 * Called by Bitbucket for each merge check run.
 * @param {unknown} event  See src/merge-check-event.js for its shape.
 */
export const run = async (event) => {
  let jira;
  try {
    jira = await jiraClient();
  } catch (error) {
    // Fail closed: without knowing where Jira is, we can't pass a PR that breaks an API.
    logger.error('merge_check.connection_read_failed', { errorName: error instanceof Error ? error.name : typeof error });
    return { success: false, message: "Blast Radius couldn't read its settings. Re-run the check." };
  }
  return createMergeCheck({ bitbucket, jira, logger })(event);
};

/**
 * The Jira client for this workspace, or null when it isn't connected yet.
 * Read on each call: an admin may have pasted a new code a moment ago.
 */
async function jiraClient() {
  const connection = await currentConnection(connections);
  return connection ? createJiraClient({ ...connection, fetch }) : null;
}

/**
 * Called by Forge when a pull request is merged or declined
 * (manifest: trigger blast-pr-closed). The return value is not used.
 * @param {unknown} event  See src/pull-request-closed.js for its shape.
 */
export const onPullRequestClosed = async (event) => {
  let jira = null;
  try {
    jira = await jiraClient();
  } catch (error) {
    logger.error('pr_closed.connection_read_failed', { errorName: error instanceof Error ? error.name : typeof error });
  }
  return createPullRequestClosedHandler({ jira, logger })(event);
};
