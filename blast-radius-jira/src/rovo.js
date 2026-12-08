/**
 * Forge entry points for the Rovo actions / MCP tools
 * (manifest: function handlers rovo.whoConsumes, rovo.impactOfChange, …).
 *
 * This file only connects real Forge storage and Jira to the tested logic in
 * ./rovo/actions.js. Keep it small.
 */
import api, { assumeTrustedRoute } from '@forge/api';
import { kvs } from '@forge/kvs';

import { createStores } from './storage/stores.js';
import { createRovoActions } from './rovo/actions.js';
import { createPanelActions } from './panel/panel-actions.js';
import { createJiraApi } from './jira/jira-api.js';

/**
 * One JSON line per event, for `forge logs`. Never log secrets or tool input content.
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
 * Used only by acknowledge-change, exactly like the panel: the acknowledgement
 * comment is posted as the app after the owner check has passed, and the
 * client encodes every path value, which is why assumeTrustedRoute is safe here.
 */
const jira = createJiraApi((path, init) => api.asApp().requestJira(assumeTrustedRoute(path), init));
const panel = createPanelActions({ stores, now: () => new Date(), jira, logger });

const actions = createRovoActions({ stores, logger, panel, jira });

export const whoConsumes = actions.whoConsumes;
export const impactOfChange = actions.impactOfChange;
export const checkContractChange = actions.checkContractChange;
export const draftMigrationNote = actions.draftMigrationNote;
export const pendingAcknowledgements = actions.pendingAcknowledgements;
export const acknowledgeChange = actions.acknowledgeChange;
