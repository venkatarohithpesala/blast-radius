/**
 * Forge resolver for the Blast Radius dashboard page
 * (manifest: jira:globalPage blast-radius-dashboard, then function dashboard-resolver, then dashboard.handler).
 *
 * Read-only: it never changes Jira or storage. Every signed-in Jira user who
 * can open the app's page may see it (the same facts the Rovo agent answers
 * with). As a guard, calls from anywhere but the dashboard page are refused.
 * All logic lives in ./dashboard/ (unit tested).
 */
import Resolver from '@forge/resolver';
import { kvs } from '@forge/kvs';

import { createStores } from './storage/stores.js';
import { createDashboardActions, DASHBOARD_MODULE_KEY } from './dashboard/dashboard-actions.js';

const actions = createDashboardActions({ stores: createStores(kvs), now: () => new Date() });
const resolver = new Resolver();

resolver.define('getDashboard', async ({ context }) => {
  if (context?.moduleKey !== DASHBOARD_MODULE_KEY || !context?.accountId) {
    console.warn(JSON.stringify({ event: 'dashboard.refused', moduleKey: context?.moduleKey ?? null }));
    return { ok: false, error: 'This is only available on the Blast Radius page.' };
  }
  try {
    return { ok: true, dashboard: await actions.load() };
  } catch (error) {
    console.error(
      JSON.stringify({ event: 'dashboard.failed', errorMessage: error instanceof Error ? error.message : String(error) }),
    );
    return { ok: false, error: 'Blast Radius could not load its data. Please try again, or check the app logs.' };
  }
});

export const handler = resolver.getDefinitions();
