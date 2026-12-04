/**
 * Forge entry point for the Blast Radius merge check (manifest: handler index.run).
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
  // Read config on each run: Forge variables only change after a deploy,
  // but reading here keeps the module free of start-up side effects.
  const url = process.env.BLAST_TRIGGER_URL;
  const secret = process.env.BLAST_SHARED_SECRET;
  const jira = url && secret ? createJiraClient({ url, secret, fetch }) : null;

  return createMergeCheck({ bitbucket, jira, logger })(event);
};
