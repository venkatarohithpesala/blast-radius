// @ts-check
/**
 * The five Rovo actions, which are also the app's MCP tools (manifest:
 * `action` modules, listed in the `rovo:agent` and in `rovo:mcp` → tools).
 *
 * Each handler gets the action inputs as top-level keys of `payload`, loads
 * what it needs from storage, and returns a JSON object that Rovo (or an MCP
 * client) turns into a natural-language answer.
 *
 * All five are read-only (actionVerb GET): they never change Jira or storage.
 * Who is asking comes from the Forge context, never from an input.
 * Unexpected errors become a short { error } answer; details go to the logs.
 *
 * src/rovo.js wires these to Forge; everything here is unit tested.
 */
import {
  whoConsumes,
  impactOfChange,
  checkContractChange,
  draftMigrationNote,
  pendingAcknowledgements,
} from './queries.js';

/** @typedef {ReturnType<typeof import('../storage/stores.js').createStores>} Stores */
/**
 * @typedef {{
 *   info(event: string, fields?: Record<string, unknown>): void,
 *   error(event: string, fields?: Record<string, unknown>): void,
 * }} Logger
 */

/**
 * The asking user's account id. Forge puts it in the invocation context; the
 * docs show it both inside payload.context and on the context argument, so
 * both are checked. Never taken from an action input.
 * @param {any} payload
 * @param {any} context
 * @returns {string | null}
 */
export function askingAccountId(payload, context) {
  const candidates = [payload?.context?.accountId, context?.principal?.accountId, context?.accountId];
  const found = candidates.find((value) => typeof value === 'string' && value.length > 0);
  return found ?? null;
}

/**
 * @param {Object} deps
 * @param {Stores} deps.stores
 * @param {Logger} deps.logger
 * @param {() => number} [deps.clock]
 */
export function createRovoActions({ stores, logger, clock = Date.now }) {
  /**
   * Wrap one action: time it, log it (input sizes only, never content), and
   * turn unexpected errors into a safe answer.
   * @param {string} name
   * @param {(payload: any, context: any) => Promise<Record<string, unknown>>} run
   * @returns {(payload: any, context: any) => Promise<Record<string, unknown>>}
   */
  const action = (name, run) => async (payload, context) => {
    const started = clock();
    const inputSizes = Object.fromEntries(
      Object.entries(payload ?? {})
        .filter(([key, value]) => key !== 'context' && typeof value === 'string')
        .map(([key, value]) => [key, value.length]),
    );
    try {
      const result = await run(payload ?? {}, context);
      logger.info('rovo.action', { action: name, inputSizes, ok: !('error' in result), ms: clock() - started });
      return result;
    } catch (error) {
      logger.error('rovo.action_failed', {
        action: name,
        inputSizes,
        errorName: error instanceof Error ? error.name : typeof error,
        errorMessage: error instanceof Error ? error.message : String(error),
      });
      return { error: 'Blast Radius could not answer right now. Please try again in a moment.' };
    }
  };

  return {
    whoConsumes: action('who-consumes', async (payload) => whoConsumes(await stores.getRegistry(), payload)),

    impactOfChange: action('impact-of-change', async (payload) => {
      const [registry, records] = await Promise.all([stores.getRegistry(), stores.listRecords()]);
      return impactOfChange(registry, records, payload);
    }),

    checkContractChange: action('check-contract-change', async (payload) =>
      checkContractChange(await stores.getRegistry(), payload),
    ),

    draftMigrationNote: action('draft-migration-note', async (payload) => {
      const [registry, records] = await Promise.all([stores.getRegistry(), stores.listRecords()]);
      return draftMigrationNote(registry, records, payload);
    }),

    pendingAcknowledgements: action('pending-acknowledgements', async (payload, context) => {
      const [registry, records] = await Promise.all([stores.getRegistry(), stores.listRecords()]);
      return pendingAcknowledgements(registry, records, { team: payload.team, accountId: askingAccountId(payload, context) });
    }),
  };
}
