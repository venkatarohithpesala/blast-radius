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
 * @param {PullRequestAnalysis} analysis
 * @param {JiraVerdict | null} verdict  null when there were no breaking changes to report.
 * @returns {MergeCheckResult}
 */
export function buildCheckResult(analysis, verdict) {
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

  const summary = `${plural(count, 'breaking change')} in ${files}: ${listChanges(analysis.breakingChanges)}.`;
  const teams =
    verdict.affectedTeams.length > 0 ? ` Affected teams: ${verdict.affectedTeams.join(', ')}.` : '';
  const jiraMessage = verdict.message ? ` ${verdict.message}` : '';

  return verdict.verdict === 'passed'
    ? pass(`${summary}${teams}${jiraMessage}`)
    : fail(`${summary}${teams}${jiraMessage}`);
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
      return fail('Jira rejected the request. Ask an admin to check that both apps use the same shared secret.');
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
