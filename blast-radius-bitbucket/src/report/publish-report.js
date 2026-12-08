// @ts-check
/**
 * Publish the Blast Radius report (see build-report.js) on the PR's latest commit.
 *
 * Best effort: the report is extra information next to the merge check. If
 * Bitbucket refuses or is slow, we log it and the merge check result stays
 * exactly the same. This function never throws.
 *
 * Steps: delete the old report (which also removes its old annotations, e.g.
 * for changes that were fixed), create the new report, add its annotations.
 */
import { buildReport, REPORT_ID } from './build-report.js';

/** @typedef {import('../analyse-pull-request.js').PullRequestAnalysis} PullRequestAnalysis */
/** @typedef {import('../analyse-pull-request.js').BitbucketClient} BitbucketClient */
/** @typedef {import('../bitbucket/bitbucket-client.js').RepoRef} RepoRef */
/** @typedef {import('../jira/jira-client.js').JiraVerdict} JiraVerdict */
/** @typedef {import('../merge-check.js').Logger} Logger */

/**
 * @param {Object} input
 * @param {BitbucketClient} input.bitbucket
 * @param {Logger} input.logger
 * @param {RepoRef} input.ref
 * @param {PullRequestAnalysis} input.analysis
 * @param {JiraVerdict | null} input.verdict
 * @param {{ success: boolean, message: string }} input.result  The merge check result.
 * @returns {Promise<boolean>} true when the report was published.
 */
export async function publishReport({ bitbucket, logger, ref, analysis, verdict, result }) {
  // No contract file in the PR: nothing to report (keeps unrelated PRs uncluttered).
  if (analysis.contracts.length === 0 && analysis.problems.length === 0) return false;

  const commit = analysis.pullRequest.sourceCommit;
  const ids = { repository: ref.repository, pullRequestId: analysis.pullRequest.id };
  try {
    const { report, annotations } = buildReport({ analysis, verdict, success: result.success, message: result.message });
    await bitbucket.deleteReport(ref, commit, REPORT_ID);
    await bitbucket.putReport(ref, commit, REPORT_ID, report);
    if (annotations.length > 0) await bitbucket.addAnnotations(ref, commit, REPORT_ID, annotations);
    logger.info('report.published', { ...ids, result: report.result, annotations: annotations.length });
    return true;
  } catch (error) {
    logger.warn('report.failed', {
      ...ids,
      errorName: error instanceof Error ? error.name : typeof error,
      errorMessage: error instanceof Error ? error.message : String(error),
      status: /** @type {{ status?: number }} */ (error)?.status ?? null,
    });
    return false;
  }
}
