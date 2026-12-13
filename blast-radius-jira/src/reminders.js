/**
 * Forge entry point for the daily reminders
 * (manifest: scheduledTrigger blast-reminders, then function send-reminders, then reminders.run).
 *
 * This file only connects real Forge storage and Jira to the tested logic in
 * ./reminders/reminders.js. Keep it small.
 *
 * Forge notes (scheduled trigger docs):
 *   - the first run is about 5 minutes after deploy, then once a day;
 *   - a thrown error is not retried, and the return value is ignored;
 *   - an invocation can very rarely run twice: the "at most one reminder per
 *     team per day" rule makes that harmless.
 */
import api, { assumeTrustedRoute } from '@forge/api';
import { kvs } from '@forge/kvs';

import { createStores } from './storage/stores.js';
import { createJiraApi } from './jira/jira-api.js';
import { createReminderJob } from './reminders/reminders.js';

/**
 * One JSON line per event, for `forge logs`.
 * @param {'log'|'warn'|'error'} level
 */
const logAt =
  (level) =>
  /** @param {string} event @param {Record<string, unknown>} [fields] */
  (event, fields = {}) =>
    console[level](JSON.stringify({ event, ...fields }));

/**
 * Reminders are posted as the app (there is no signed-in user in a scheduled
 * job). The client encodes every path value, which is why assumeTrustedRoute is safe.
 */
const jira = createJiraApi((path, init) => api.asApp().requestJira(assumeTrustedRoute(path), init));
const job = createReminderJob({
  stores: createStores(kvs),
  jira,
  now: () => new Date(),
  logger: { info: logAt('log'), warn: logAt('warn') },
});

export const run = async () => {
  try {
    await job.run();
  } catch (error) {
    // Only reading the records can fail here (each team is handled on its own).
    console.error(JSON.stringify({ event: 'reminders.run_failed', errorMessage: error instanceof Error ? error.message : String(error) }));
  }
};
