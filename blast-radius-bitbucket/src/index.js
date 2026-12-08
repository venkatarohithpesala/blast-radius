/**
 * Forge entry points (manifest: function handlers):
 *   index.run                  – the Blast Radius merge check
 *   index.onPullRequestClosed  – a pull request was merged or declined
 *
 * This file only connects real Forge services to the tested logic in
 * ./merge-check.js. Keep it small: anything with logic belongs elsewhere.
 *
 * Configuration (encrypted Forge variables, set with `forge variables set --encrypt`):
 *   BLAST_TRIGGER_URL    The Jira app's web trigger URL.
 *   BLAST_SHARED_SECRET  Secret shared with the Jira app, used to sign requests.
 */
import api, { fetch, assumeTrustedRoute } from '@forge/api';

import { createBitbucketClient } from './bitbucket/bitbucket-client.js';
import { createJiraClient } from './jira/jira-client.js';
import { createMergeCheck } from './merge-check.js';
import { createPullRequestClosedHandler } from './pull-request-closed.js';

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

/**
 * Called by Bitbucket for each merge check run.
 * @param {unknown} event  See src/merge-check-event.js for its shape.
 */
export const run = async (event) => {
  return createMergeCheck({ bitbucket, jira: jiraClient(), logger })(event);
};

/**
 * The Jira client, or null when the app isn't configured yet.
 * Config is read on each call (Forge variables only change on deploy).
 */
function jiraClient() {
  const url = process.env.BLAST_TRIGGER_URL;
  const secret = process.env.BLAST_SHARED_SECRET;
  return url && secret ? createJiraClient({ url, secret, fetch }) : null;
}

/**
 * Called by Forge when a pull request is merged or declined
 * (manifest: trigger blast-pr-closed). The return value is not used.
 * @param {unknown} event  See src/pull-request-closed.js for its shape.
 */
export const onPullRequestClosed = async (event) => createPullRequestClosedHandler({ jira: jiraClient(), logger })(event);
