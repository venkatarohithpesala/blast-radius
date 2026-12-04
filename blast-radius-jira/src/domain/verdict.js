// @ts-check
/**
 * Deciding the merge check result from a PR record.
 *
 *   blocked → at least one affected team hasn't acknowledged its current changes
 *             (or the change set was too large to analyse safely);
 *   passed  → no registered team is affected, or every affected team acknowledged.
 *
 * The reply shape `{ verdict, message, affectedTeams }` is what the Bitbucket
 * app expects (blast-radius-bitbucket/src/jira/jira-client.js → parseVerdict).
 */
import { isAcknowledged } from './pr-record.js';

/** @typedef {import('./pr-record.js').PrRecord} PrRecord */
/** @typedef {import('./pr-record.js').TeamState} TeamState */

/**
 * @typedef {Object} Verdict
 * @property {'blocked'|'passed'} verdict
 * @property {string} message
 * @property {string[]} affectedTeams
 */

/**
 * @param {PrRecord} record
 * @returns {Verdict}
 */
export function buildVerdict(record) {
  const active = record.teams.filter((team) => team.active);
  const affectedTeams = active.map((team) => team.team);

  if (record.truncated) {
    return {
      verdict: 'blocked',
      message: `This PR has ${record.totalBreakingChanges} breaking changes, too many to analyse safely. Split it into smaller PRs.`,
      affectedTeams,
    };
  }

  if (active.length === 0) {
    const unregistered =
      record.unregisteredFiles.length > 0
        ? ` Not registered in Blast Radius: ${record.unregisteredFiles.join(', ')}. Register it so its consumers can be found.`
        : '';
    return { verdict: 'passed', message: `No registered team uses the changed operations.${unregistered}`, affectedTeams };
  }

  const pending = active.filter((team) => !isAcknowledged(team));
  const details = record.providerIssueKey ? ` Details in ${record.providerIssueKey}.` : '';

  if (pending.length > 0) {
    return {
      verdict: 'blocked',
      message: `Waiting for acknowledgement from ${pending.map(describeTeam).join(', ')}.${details}`,
      affectedTeams,
    };
  }
  return {
    verdict: 'passed',
    message: `All affected teams acknowledged: ${active.map(describeTeam).join(', ')}.${details}`,
    affectedTeams,
  };
}

/**
 * "Ledger (LED-1)", or "Ledger" before its work item exists.
 * @param {TeamState} team
 */
function describeTeam(team) {
  return team.issueKey ? `${team.team} (${team.issueKey})` : team.team;
}
