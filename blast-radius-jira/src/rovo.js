/**
 * Forge entry points for the Rovo actions / MCP tools
 * (manifest: function handlers rovo.whoConsumes, rovo.impactOfChange, …).
 *
 * This file only connects real Forge storage to the tested logic in
 * ./rovo/actions.js. Keep it small.
 */
import { kvs } from '@forge/kvs';

import { createStores } from './storage/stores.js';
import { createRovoActions } from './rovo/actions.js';

/**
 * One JSON line per event, for `forge logs`. Never log secrets or tool input content.
 * @param {'log'|'warn'|'error'} level
 */
const logAt =
  (level) =>
  /** @param {string} event @param {Record<string, unknown>} [fields] */
  (event, fields = {}) =>
    console[level](JSON.stringify({ event, ...fields }));

const actions = createRovoActions({
  stores: createStores(kvs),
  logger: { info: logAt('log'), error: logAt('error') },
});

export const whoConsumes = actions.whoConsumes;
export const impactOfChange = actions.impactOfChange;
export const checkContractChange = actions.checkContractChange;
export const draftMigrationNote = actions.draftMigrationNote;
export const pendingAcknowledgements = actions.pendingAcknowledgements;
