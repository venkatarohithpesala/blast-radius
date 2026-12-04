/**
 * Forge entry point for the "blast-ingest" web trigger (manifest: handler ingest.handler).
 *
 * This file only connects real Forge services to the tested logic in
 * ./webtrigger/handle-ingest.js. Keep it small.
 *
 * Configuration (encrypted Forge variable, set with `forge variables set --encrypt`):
 *   BLAST_SHARED_SECRET  Secret shared with the Bitbucket app, used to verify requests.
 */
import { kvs } from '@forge/kvs';

import { createStores } from './storage/stores.js';
import { createIngestHandler } from './webtrigger/handle-ingest.js';

/**
 * Logs one JSON line per event so `forge logs` is easy to search. Never log secrets.
 * @param {'log'|'warn'|'error'} level
 */
const logAt =
  (level) =>
  /** @param {string} event @param {Record<string, unknown>} [fields] */
  (event, fields = {}) =>
    console[level](JSON.stringify({ event, ...fields }));
const logger = { info: logAt('log'), warn: logAt('warn'), error: logAt('error') };

const stores = createStores(kvs);

/**
 * Called by Forge for each request to the web trigger URL.
 * @param {unknown} event
 */
export const handler = async (event) =>
  createIngestHandler({
    // Read on each call: Forge variables change only on deploy, but this keeps
    // the module free of start-up side effects.
    secret: process.env.BLAST_SHARED_SECRET,
    stores,
    now: () => new Date(),
    logger,
  })(event);
