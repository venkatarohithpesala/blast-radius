// @ts-check
/**
 * Building what the merge check shows on the pull request.
 *
 * Bitbucket expects `{ success: boolean, message: string }` from a merge check.
 * Rules:
 *   - Fail closed: anything unexpected is `success: false`, never a silent pass.
 *   - Messages are short, specific and say what to do next.
 *   - No secrets, URLs or stack traces in messages (people can read them).
 */
import { BitbucketApiError } from './bitbucket/bitbucket-client.js';
import { JiraClientError } from './jira/jira-client.js';

/** Keep PR messages readable; longer text is cut with "…". */
export const MAX_MESSAGE_LENGTH = 1000;

/** How many breaking changes to spell out before saying "and N more". */
const CHANGES_TO_LIST = 3;

/**
 * @typedef {{ success: boolean, message: string }} MergeCheckResult
 * @typedef {import('./analyse-pull-request.js').PullRequestAnalysis} PullRequestAnalysis
 * @typedef {import('./jira/jira-client.js').JiraVerdict} JiraVerdict
 */

/**
 * Result for a completed analysis (and Jira's verdict, if we asked Jira).
 *
 * When the Blast Radius report was published on the pull request, the message
 * leads with the decision ("Waiting for Ledger (LED-1) to acknowledge.") and
 * points to the report, which lists every change. Without a report, the
 * message itself lists the changes, so nothing is lost.
 *
 * @param {PullRequestAnalysis} analysis
 * @param {JiraVerdict | null} verdict  null when there were no breaking changes to report.
 * @param {{ reportPublished?: boolean }} [options]
 * @returns {MergeCheckResult}
 */
export function buildCheckResult(analysis, verdict, { reportPublished = false } = {}) {
  if (analysis.problems.length > 0) {
    return fail(`Blast Radius can't pass this PR: ${analysis.problems.join(' ')}`);
  }
  if (analysis.contracts.length === 0) {
    return pass('No API contract files changed in this PR.');
  }

  const files = analysis.contracts.map((contract) => contract.file).join(', ');
  const count = analysis.breakingChanges.length;
  if (count === 0) {
    const notes = analysis.notes.length > 0 ? ` Note: ${analysis.notes.join(' ')}` : '';
    return pass(`Checked ${files}: no breaking changes.${notes}`);
  }

  if (!verdict) {
    // Breaking changes but no verdict means something went wrong upstream.
    return fail('Blast Radius found breaking changes but has no verdict from Jira. Re-run the check.');
  }

  if (reportPublished) {
    const message = shortMessage(verdict, `${plural(count, 'breaking API change')} in ${files}`, count);
    return verdict.verdict === 'passed' ? pass(message) : fail(message);
  }

  const summary = `${plural(count, 'breaking change')} in ${files}: ${listChanges(analysis.breakingChanges)}.`;
  const teams =
    verdict.affectedTeams.length > 0 ? ` Affected teams: ${verdict.affectedTeams.join(', ')}.` : '';
  const jiraMessage = verdict.message ? ` ${verdict.message}` : '';

  return verdict.verdict === 'passed'
    ? pass(`${summary}${teams}${jiraMessage}`)
    : fail(`${summary}${teams}${jiraMessage}`);
}

/**
 * The decision first, then what changed, then where to look.
 *   "Waiting for Ledger (LED-1) to acknowledge. 4 breaking API changes in
 *    openapi.yaml affect Checkout and Ledger. Details in the Blast Radius
 *    report on this pull request and in PAY-1."
 * @param {JiraVerdict} verdict
 * @param {string} changes  e.g. "4 breaking API changes in openapi.yaml"
 * @param {number} count
 */
function shortMessage(verdict, changes, count) {
  const teams = verdict.teams;
  const pending = teams.filter((team) => !team.acknowledged);
  let lead;
  let body = `${changes}.`;
  if (teams.length === 0) {
    // Older Jira app (no team details), or no registered team is affected.
    lead = verdict.message;
  } else if (verdict.verdict === 'passed' && pending.length === 0) {
    lead = `All affected teams acknowledged: ${teams.map(describeTeam).join(', ')}.`;
  } else if (pending.length > 0) {
    lead = `Waiting for ${joinNames(pending.map(describeTeam))} to acknowledge.`;
    body = `${changes} ${count === 1 ? 'affects' : 'affect'} ${joinNames(teams.map((team) => team.team))}.`;
  } else {
    lead = verdict.message; // e.g. blocked because the PR is too large to analyse.
  }
  const where = verdict.providerWorkItem
    ? `Details in the Blast Radius report on this pull request and in ${verdict.providerWorkItem}.`
    : 'Details in the Blast Radius report on this pull request.';
  return [lead, body, where].filter(Boolean).join(' ');
}

/** "Ledger (LED-1)", or "Ledger" before its work item exists. @param {{ team: string, workItem: string | null }} team */
function describeTeam(team) {
  return team.workItem ? `${team.team} (${team.workItem})` : team.team;
}

/** "Checkout and Ledger", "A, B and C". @param {string[]} names */
function joinNames(names) {
  return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/**
 * Result when a PR breaks an API but this workspace isn't connected to Jira,
 * so nobody can say which teams are affected.
 * @param {number} count  Breaking changes found.
 * @returns {MergeCheckResult}
 */
export function notConnectedResult(count) {
  return fail(
    `Blast Radius found ${plural(count, 'breaking API change')}, but this workspace isn't connected to Jira yet, ` +
      'so it can\'t tell which teams are affected. A workspace admin can connect it in Workspace settings → Blast Radius.',
  );
}

/**
 * Result when the check couldn't run. Picks a message by error type.
 * @param {unknown} error
 * @returns {MergeCheckResult}
 */
export function buildErrorResult(error) {
  if (error instanceof BitbucketApiError) {
    if (error.status === 401 || error.status === 403) {
      return fail(
        "Blast Radius doesn't have permission to read this repository. Ask a Bitbucket admin to update the app.",
      );
    }
    if (error.status === 404) {
      return fail("Blast Radius couldn't find this pull request's commits. Re-run the check.");
    }
    return fail("Blast Radius couldn't read the pull request from Bitbucket. Re-run the check.");
  }
  if (error instanceof JiraClientError) {
    if (error.reason === 'http_error' && error.status === 401) {
      return fail(
        'Jira rejected the request: the connection code was replaced or removed. A workspace admin can paste a new code in Workspace settings → Blast Radius.',
      );
    }
    if (error.reason === 'timeout' || error.reason === 'unreachable') {
      return fail("Blast Radius couldn't reach Jira. Re-run the check.");
    }
    return fail("Jira couldn't process this check. Re-run the check, or ask an admin to look at the app logs.");
  }
  return fail('Blast Radius hit an unexpected error. Re-run the check, or ask an admin to look at the app logs.');
}

/**
 * "POST /refunds: Request body: field "currency" is now required; ... and 2 more"
 * @param {Array<{ method: string, path: string, detail: string }>} changes
 */
function listChanges(changes) {
  const listed = changes
    .slice(0, CHANGES_TO_LIST)
    .map((change) => `${change.method} ${change.path} (${change.detail})`)
    .join('; ');
  const more = changes.length - CHANGES_TO_LIST;
  return more > 0 ? `${listed}; and ${more} more` : listed;
}

/**
 * @param {number} count
 * @param {string} noun
 */
function plural(count, noun) {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

/** @param {string} message @returns {MergeCheckResult} */
function pass(message) {
  return { success: true, message: truncate(message) };
}

/** @param {string} message @returns {MergeCheckResult} */
function fail(message) {
  return { success: false, message: truncate(message) };
}

/** @param {string} text */
function truncate(text) {
  return text.length <= MAX_MESSAGE_LENGTH ? text : `${text.slice(0, MAX_MESSAGE_LENGTH - 1)}…`;
}
