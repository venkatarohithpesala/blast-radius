// @ts-check
/**
 * The impact engine: from breaking changes and the registry, find the affected teams.
 *
 * A breaking change affects a consumer team when:
 *   1. it is in a contract file that the registry knows as an API
 *      (same Bitbucket repository + same contract file path), and
 *   2. the team's registry entry lists that operation for that API
 *      (compared with operationKey, so {id} vs {refundId} still matches).
 *
 * Pure function, fully unit tested. Also used by the Rovo / MCP tools later.
 */
import { operationKey } from './operations.js';

/** @typedef {import('./registry.js').Registry} Registry */
/** @typedef {import('./registry.js').Api} Api */
/** @typedef {import('./registry.js').Consumer} Consumer */
/** @typedef {import('./payload.js').IncomingBreakingChange} IncomingBreakingChange */

/**
 * @typedef {Object} AffectedTeam
 * @property {Consumer} consumer
 * @property {IncomingBreakingChange[]} changes  Only the changes this team uses.
 */

/**
 * @typedef {Object} ImpactResult
 * @property {Api[]} apis                  Registered APIs touched by these changes.
 * @property {AffectedTeam[]} affected     Sorted by team name.
 * @property {string[]} unregisteredFiles  Contract files with breaking changes that no API entry covers.
 */

/**
 * @param {Registry} registry
 * @param {string} repositoryName   Lower-case "workspace/repo".
 * @param {IncomingBreakingChange[]} changes
 * @returns {ImpactResult}
 */
export function findAffectedTeams(registry, repositoryName, changes) {
  const repo = repositoryName.toLowerCase();

  // Which registered API (if any) each changed contract file belongs to.
  /** @type {Map<string, Api>} */
  const apiByFile = new Map();
  for (const api of registry.apis) {
    if (api.repository === repo) apiByFile.set(api.contractFile, api);
  }

  const touchedApis = new Map();
  const unregisteredFiles = new Set();
  // Changes grouped by API id, then by operation key, for fast lookup.
  /** @type {Map<string, Map<string, IncomingBreakingChange[]>>} */
  const changesByApi = new Map();

  for (const change of changes) {
    const api = apiByFile.get(change.contractFile);
    if (!api) {
      unregisteredFiles.add(change.contractFile);
      continue;
    }
    touchedApis.set(api.id, api);
    const byOperation = changesByApi.get(api.id) ?? new Map();
    const key = operationKey(change);
    byOperation.set(key, [...(byOperation.get(key) ?? []), change]);
    changesByApi.set(api.id, byOperation);
  }

  /** @type {AffectedTeam[]} */
  const affected = [];
  for (const consumer of registry.consumers) {
    /** @type {IncomingBreakingChange[]} */
    const teamChanges = [];
    for (const use of consumer.uses) {
      const byOperation = changesByApi.get(use.api);
      if (!byOperation) continue;
      for (const text of use.operations) {
        const [method, ...rest] = text.split(' ');
        teamChanges.push(...(byOperation.get(operationKey({ method, path: rest.join(' ') })) ?? []));
      }
    }
    if (teamChanges.length > 0) affected.push({ consumer, changes: teamChanges });
  }

  affected.sort((a, b) => a.consumer.team.localeCompare(b.consumer.team));
  return {
    apis: [...touchedApis.values()],
    affected,
    unregisteredFiles: [...unregisteredFiles].sort(),
  };
}
