/**
 * Forge resolvers for the Blast Radius admin page (manifest: handler admin.handler).
 *
 * The admin page (jira:adminPage) is only shown to Jira administrators. As an
 * extra guard, every resolver also checks it was called from that page.
 * All logic lives in ./registry-admin/admin-actions.js (unit tested).
 */
import Resolver from '@forge/resolver';
import { kvs } from '@forge/kvs';

import { createStores } from './storage/stores.js';
import { createAdminActions } from './registry-admin/admin-actions.js';

/** Must match the jira:adminPage module key in manifest.yml. */
export const ADMIN_MODULE_KEY = 'blast-radius-admin';

const actions = createAdminActions({ stores: createStores(kvs) });
const resolver = new Resolver();

/**
 * Wrap a resolver: refuse calls from anywhere but the admin page, and turn
 * unexpected errors into a safe message (details go to the logs only).
 * @param {string} name
 * @param {(payload: any, accountId: string) => Promise<unknown>} run
 */
function define(name, run) {
  resolver.define(name, async ({ payload, context }) => {
    if (context?.moduleKey !== ADMIN_MODULE_KEY || !context?.accountId) {
      console.warn(JSON.stringify({ event: 'admin.refused', resolver: name, moduleKey: context?.moduleKey ?? null }));
      return { ok: false, errors: ['This action is only available on the Blast Radius admin page.'] };
    }
    try {
      return await run(payload ?? {}, context.accountId);
    } catch (error) {
      console.error(
        JSON.stringify({ event: 'admin.failed', resolver: name, errorMessage: error instanceof Error ? error.message : String(error) }),
      );
      return { ok: false, errors: ['Something went wrong. Please try again, or check the app logs.'] };
    }
  });
}

define('loadRegistry', async () => ({ ok: true, ...(await actions.load()) }));
define('previewRegistry', async ({ yaml }) => actions.preview(yaml));
define('saveRegistry', async ({ yaml }, accountId) => {
  const result = await actions.save(yaml);
  if (result.ok) {
    // Audit trail: who changed the registry, and its new size.
    console.log(
      JSON.stringify({
        event: 'admin.registry_saved',
        accountId,
        apis: result.summary?.apis.length,
        consumers: result.summary?.consumers.length,
      }),
    );
  }
  return result;
});

export const handler = resolver.getDefinitions();
