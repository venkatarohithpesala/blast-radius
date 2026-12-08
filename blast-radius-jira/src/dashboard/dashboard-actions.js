// @ts-check
/**
 * Loading the dashboard: read the registry, the PR records and the reminder
 * counts from storage (in parallel), then build the page data.
 *
 * src/dashboard.js exposes this as a Forge resolver. Unit tested with the
 * in-memory storage.
 */
import { buildDashboard } from './build-dashboard.js';

/** Must match the jira:globalPage module key in manifest.yml (checked in test/manifest.test.js). */
export const DASHBOARD_MODULE_KEY = 'blast-radius-dashboard';

/** @typedef {ReturnType<typeof import('../storage/stores.js').createStores>} Stores */

/**
 * @param {Object} deps
 * @param {Stores} deps.stores
 * @param {() => Date} deps.now
 */
export function createDashboardActions({ stores, now }) {
  return {
    /** @returns {Promise<import('./build-dashboard.js').Dashboard>} */
    async load() {
      const [registry, records, reminders] = await Promise.all([
        stores.getRegistry(),
        stores.listRecords(),
        stores.listReminders(),
      ]);
      return buildDashboard({ registry, records, reminders, now: now() });
    },
  };
}
