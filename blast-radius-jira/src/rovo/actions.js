// @ts-check
/**
 * The Rovo actions (manifest: `action` modules, listed in the `rovo:agent`).
 *
 * Each handler gets the action inputs as top-level keys of `payload`, loads
 * what it needs from storage, and returns a JSON object that Rovo (or an MCP
 * client) turns into a natural-language answer.
 *
 * Five are read-only (actionVerb GET) and are also the app's MCP tools
 * (`rovo:mcp` → tools): they never change Jira or storage.
 *
 * One changes something: acknowledgeChange (actionVerb UPDATE). It is offered
 * to the Rovo agent only, NOT to MCP clients: a person acknowledges for their
 * own team in Rovo chat; a coding agent never signs off for a team. It reuses
 * the panel's acknowledge logic, so the rules are identical: only the team's
 * registered owner can acknowledge, and a comment is added to the work item.
 *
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
  parseWorkItemKey,
  findWorkItem,
  providerWorkItemError,
  acknowledgementAnswer,
} from './queries.js';

/** @typedef {ReturnType<typeof import('../storage/stores.js').createStores>} Stores */
/** @typedef {ReturnType<typeof import('../panel/panel-actions.js').createPanelActions>} PanelActions */
/** @typedef {{ getIssue(key: string): Promise<{ id: string, key: string } | null> }} IssueLookup */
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
 * @param {PanelActions | null} [deps.panel]  The panel's acknowledge logic (needed by acknowledgeChange).
 * @param {IssueLookup | null} [deps.jira]    Finds a work item's id for records saved before ids were stored.
 */
export function createRovoActions({ stores, logger, clock = Date.now, panel = null, jira = null }) {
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

    /**
     * "Acknowledge LED-1 for me." The asking user acknowledges their team's
     * changes. Rovo asks the user to confirm before running an UPDATE action.
     */
    acknowledgeChange: action('acknowledge-change', async (payload, context) => {
      if (!panel) return { error: 'Acknowledging is not available here. Use the Blast Radius panel on the work item.' };
      const accountId = askingAccountId(payload, context);
      if (!accountId) return { error: 'Blast Radius could not tell who is asking, so nothing was acknowledged.' };

      const key = parseWorkItemKey(payload.workItem);
      if (!key) {
        return {
          error: 'Say which migration work item to acknowledge, by its key (for example LED-1). "What do I still need to acknowledge?" lists them.',
        };
      }

      const found = findWorkItem(await stores.listRecords(), key);
      if (!found) return { error: `${key} is not a work item Blast Radius created for a breaking API change, so there is nothing to acknowledge.` };
      if (!found.team) return { error: providerWorkItemError(found.record, key) };

      // Records saved before 5 Dec 2026 have the key but not the permanent id.
      const issueId = found.team.issueId ?? (jira ? (await jira.getIssue(key))?.id : null) ?? null;
      if (!issueId) return { error: `Blast Radius could not open ${key}. Use the Acknowledge button in the Blast Radius panel on the work item instead.` };

      const result = await panel.acknowledge(issueId, accountId, { via: 'rovo' });
      if (!result.ok) return { error: `Nothing was acknowledged. ${result.error}` };
      // The panel logic found the team from the work item itself; answer for that team.
      return acknowledgementAnswer(result.record, result.view.team?.consumerId ?? found.team.consumerId, key, result.acknowledgedNow);
    }),
  };
}
