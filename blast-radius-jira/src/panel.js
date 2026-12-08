/**
 * Forge entry points for the Blast Radius panel on work items
 * (manifest: jira:issueContext "blast-radius-panel").
 *
 *   handler  → resolvers the panel calls: getPanel, acknowledge
 *   status   → the short status shown while the panel is collapsed (dynamicProperties)
 *
 * All logic lives in ./panel/panel-actions.js (unit tested). Who and which
 * work item always come from the Forge context, never from the payload.
 */
import Resolver from '@forge/resolver';
import api, { assumeTrustedRoute } from '@forge/api';
import { kvs } from '@forge/kvs';

import { createStores } from './storage/stores.js';
import { createPanelActions } from './panel/panel-actions.js';
import { createJiraApi } from './jira/jira-api.js';

/** Must match the jira:issueContext module key in manifest.yml. */
export const PANEL_MODULE_KEY = 'blast-radius-panel';

/**
 * One JSON line per event, for `forge logs`. Never log secrets.
 * @param {'log'|'warn'|'error'} level
 */
const logAt =
  (level) =>
  /** @param {string} event @param {Record<string, unknown>} [fields] */
  (event, fields = {}) =>
    console[level](JSON.stringify({ event, ...fields }));
const logger = { info: logAt('log'), warn: logAt('warn'), error: logAt('error') };

/**
 * The comment is posted as the app: the acknowledgement itself was already
 * authorised (only the registered owner can make it), and the client encodes
 * every path value, which is why assumeTrustedRoute is safe here.
 */
const jira = createJiraApi((path, init) => api.asApp().requestJira(assumeTrustedRoute(path), init));
const actions = createPanelActions({ stores: createStores(kvs), now: () => new Date(), jira, logger });
const resolver = new Resolver();

/**
 * Wrap a resolver: only from the panel, with a signed-in user and a work item;
 * turn unexpected errors into a safe message (details go to the logs only).
 * @param {string} name
 * @param {(issueId: string, accountId: string) => Promise<unknown>} run
 */
function define(name, run) {
  resolver.define(name, async ({ context }) => {
    const issueId = String(context?.extension?.issue?.id ?? '');
    const accountId = context?.accountId;
    if (context?.moduleKey !== PANEL_MODULE_KEY || !accountId || !/^[0-9]+$/.test(issueId)) {
      logger.warn('panel.refused', { resolver: name, moduleKey: context?.moduleKey ?? null });
      return { ok: false, error: 'This action is only available in the Blast Radius panel.' };
    }
    try {
      return await run(issueId, accountId);
    } catch (error) {
      logger.error('panel.failed', { resolver: name, issueId, errorMessage: error instanceof Error ? error.message : String(error) });
      return { ok: false, error: 'Something went wrong. Please try again, or check the app logs.' };
    }
  });
}

define('getPanel', async (issueId, accountId) => ({ ok: true, view: await actions.load(issueId, accountId) }));
define('acknowledge', async (issueId, accountId) => {
  const result = await actions.acknowledge(issueId, accountId);
  // The browser only needs the view; the full stored record stays on the server.
  return result.ok ? { ok: true, view: result.view, acknowledgedNow: result.acknowledgedNow } : result;
});

export const handler = resolver.getDefinitions();

/**
 * Status shown on the collapsed panel. Jira calls this with the work item in
 * payload.extension.issue. Returns {} (no status) when there is nothing to show.
 * @param {any} payload
 */
export const status = async (payload) => {
  try {
    const issueId = String(payload?.extension?.issue?.id ?? '');
    if (!/^[0-9]+$/.test(issueId)) return {};
    const value = await actions.status(issueId);
    return value ? { status: { type: 'lozenge', value } } : {};
  } catch (error) {
    logger.error('panel.status_failed', { errorMessage: error instanceof Error ? error.message : String(error) });
    return {};
  }
};
