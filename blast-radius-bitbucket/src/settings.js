/**
 * Forge resolvers for the Blast Radius workspace settings page
 * (manifest: bitbucket:workspaceSettingsMenuPage, then function settings-resolver, then settings.handler).
 *
 * Bitbucket shows workspace settings only to workspace admins. As an extra
 * guard, every resolver checks it was called from this page. All logic lives
 * in ./connection/settings-actions.js (unit tested).
 */
import Resolver from '@forge/resolver';
import { fetch } from '@forge/api';
import { kvs } from '@forge/kvs';

import { createConnectionStore, readAppVariables } from './connection/connection-store.js';
import { createSettingsActions } from './connection/settings-actions.js';
import { createJiraClient } from './jira/jira-client.js';
import { isSettingsPageCall, describeContext } from './connection/settings-module.js';

/**
 * One JSON line per event, so `forge logs` is easy to search. Never log the
 * code, the secret or the web trigger URL.
 * @param {'log'|'warn'|'error'} level
 */
const logAt =
  (level) =>
  /** @param {string} event @param {Record<string, unknown>} [fields] */
  (event, fields = {}) =>
    console[level](JSON.stringify({ event, ...fields }));
const logger = { info: logAt('log'), warn: logAt('warn'), error: logAt('error') };

const actions = createSettingsActions({
  store: createConnectionStore(kvs),
  createClient: (connection) => createJiraClient({ ...connection, fetch }),
  fallback: readAppVariables(),
  logger,
});
const resolver = new Resolver();

/**
 * Refuse calls from anywhere but the settings page; turn unexpected errors
 * into a safe message (details go to the logs only).
 * @param {string} name
 * @param {(payload: any, accountId: string | null) => Promise<unknown>} run
 */
function define(name, run) {
  resolver.define(name, async ({ payload, context }) => {
    if (!isSettingsPageCall(context)) {
      logger.warn('settings.refused', { resolver: name, ...describeContext(context) });
      return { ok: false, error: 'This action is only available on the Blast Radius settings page.' };
    }
    try {
      return await run(payload ?? {}, typeof context?.accountId === 'string' ? context.accountId : null);
    } catch (error) {
      logger.error('settings.failed', { resolver: name, errorName: error instanceof Error ? error.name : typeof error });
      return { ok: false, error: 'Something went wrong. Please try again, or check the app logs.' };
    }
  });
}

define('load', async () => actions.load());
define('save', async ({ code }, accountId) => actions.save(code, accountId));
define('test', async () => actions.test());
define('disconnect', async (_payload, accountId) => actions.disconnect(accountId));

export const handler = resolver.getDefinitions();
