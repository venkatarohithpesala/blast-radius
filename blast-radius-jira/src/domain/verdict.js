// @ts-check
/**
 * Deciding the merge check result from a PR record.
 *
 *   blocked → at least one affected team hasn't acknowledged its current changes
 *             (or the change set was too large to analyse safely);
 *   passed  → no registered team is affected, or every affected team acknowledged.
 *
 * The reply shape `{ verdict, message, affectedTeams, teams, providerWorkItem }`
 * is what the Bitbucket app expects (blast-radius-bitbucket/src/jira/jira-client.js
 * → parseVerdict). `teams` and `providerWorkItem` feed the PR report in Bitbucket;
 * older Bitbucket versions simply ignore them.
 */
import { isAcknowledged } from './pr-record.js';
import { formatOperation } from './operations.js';

/** At most this many teams are described in detail in a reply. */
export const MAX_REPLY_TEAMS = 50;

/** @typedef {import('./pr-record.js').PrRecord} PrRecord */
/** @typedef {import('./pr-record.js').TeamState} TeamState */

/**
 * @typedef {Object} Verdict
 * @property {'blocked'|'passed'} verdict
 * @property {string} message
 * @property {string[]} affectedTeams
 * @property {TeamSummary[]} teams           Each affected team in detail.
 * @property {string | null} providerWorkItem The provider's work item key (e.g. PAY-1).
 */

/**
 * @typedef {Object} TeamSummary
 * @property {string} team
 * @property {string} project         Jira space key.
 * @property {string | null} workItem Migration work item key, once created.
 * @property {boolean} acknowledged
 * @property {string[]} operations    The team's operations this PR breaks ("GET /refunds/{refundId}").
 */

/**
 * @param {PrRecord} record
 * @returns {Verdict}
 */
export function buildVerdict(record) {
  const { verdict, message, affectedTeams } = decide(record);
  const teams = record.teams
    .filter((team) => team.active)
    .slice(0, MAX_REPLY_TEAMS)
    .map((team) => ({
      team: team.team,
      project: team.project,
      workItem: team.issueKey,
      acknowledged: isAcknowledged(team),
      operations: [...new Set(team.changes.map(formatOperation))],
    }));
  return { verdict, message, affectedTeams, teams, providerWorkItem: record.providerIssueKey ?? null };
}

/**
 * The decision itself.
 * @param {PrRecord} record
 * @returns {{ verdict: 'blocked'|'passed', message: string, affectedTeams: string[] }}
 */
function decide(record) {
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
