// @ts-check
/**
 * The merge check itself: event in → { success, message } out.
 *
 * All outside services (Bitbucket, Jira, config, logging) are passed in, so
 * the whole flow is unit tested with fakes. src/index.js wires in the real
 * Forge versions.
 */
import { readMergeCheckEvent } from './merge-check-event.js';
import { analysePullRequest } from './analyse-pull-request.js';
import { buildCheckResult, buildErrorResult, notConnectedResult } from './merge-check-result.js';
import { MAX_CHANGES_PER_REQUEST } from './jira/jira-client.js';
import { publishReport } from './report/publish-report.js';

/** @typedef {import('./merge-check-result.js').MergeCheckResult} MergeCheckResult */
/** @typedef {import('./analyse-pull-request.js').BitbucketClient} BitbucketClient */
/** @typedef {ReturnType<typeof import('./jira/jira-client.js').createJiraClient>} JiraClient */

/**
 * Structured logger: one JSON object per line, easy to search in `forge logs`.
 * Never pass secrets or URLs to it.
 * @typedef {{
 *   info(event: string, fields?: Record<string, unknown>): void,
 *   warn(event: string, fields?: Record<string, unknown>): void,
 *   error(event: string, fields?: Record<string, unknown>): void,
 * }} Logger
 */

/**
 * @typedef {Object} MergeCheckDependencies
 * @property {BitbucketClient} bitbucket
 * @property {JiraClient | null} jira   null when the workspace isn't connected to Jira yet.
 * @property {Logger} logger
 */

/**
 * @param {MergeCheckDependencies} deps
 * @returns {(event: unknown) => Promise<MergeCheckResult>}
 */
export function createMergeCheck({ bitbucket, jira, logger }) {
  return async function runMergeCheck(event) {
    const target = readMergeCheckEvent(event);
    if (!target) {
      logger.error('merge_check.invalid_event');
      return { success: false, message: 'Blast Radius received an unexpected event from Bitbucket. Re-run the check.' };
    }
    const ids = { repository: target.repository, pullRequestId: target.pullRequestId, trigger: target.trigger };

    try {
      const ref = { workspace: target.workspace, repository: target.repository };
      const analysis = await analysePullRequest(bitbucket, ref, target.pullRequestId);
      logger.info('merge_check.analysed', {
        ...ids,
        contracts: analysis.contracts.map((contract) => `${contract.file} (${contract.status})`),
        breakingChanges: analysis.breakingChanges.length,
        problems: analysis.problems.length,
      });

      // Only ask Jira when there's something to decide.
      const needsVerdict = analysis.problems.length === 0 && analysis.breakingChanges.length > 0;
      if (needsVerdict && !jira) {
        // Not connected to Jira yet: pull requests that don't break an API
        // still pass, but a breaking change can't (fail closed).
        logger.warn('merge_check.not_connected', { ...ids, breakingChanges: analysis.breakingChanges.length });
        return notConnectedResult(analysis.breakingChanges.length);
      }
      const verdict = needsVerdict && jira
        ? await jira.reportBreakingChanges({
            schemaVersion: 1,
            workspace: target.workspace,
            repository: target.repository,
            repositoryName: analysis.pullRequest.repositoryName,
            pullRequestId: target.pullRequestId,
            pullRequestTitle: analysis.pullRequest.title,
            sourceBranch: analysis.pullRequest.sourceBranch,
            sourceCommit: analysis.pullRequest.sourceCommit,
            destinationBranch: analysis.pullRequest.destinationBranch,
            contracts: analysis.contracts,
            breakingChanges: analysis.breakingChanges.slice(0, MAX_CHANGES_PER_REQUEST),
            totalBreakingChanges: analysis.breakingChanges.length,
          })
        : null;

      const fullResult = buildCheckResult(analysis, verdict);

      // The readable report in the PR's "Reports" panel. Best effort: it never
      // changes pass/fail. When it is there, the check message can be short and
      // point to it; when it isn't, the message keeps listing the changes.
      const reportPublished = await publishReport({ bitbucket, logger, ref, analysis, verdict, result: fullResult });
      const result = reportPublished ? buildCheckResult(analysis, verdict, { reportPublished }) : fullResult;
      logger.info('merge_check.result', { ...ids, success: result.success, verdict: verdict?.verdict ?? null, reportPublished });
      return result;
    } catch (error) {
      logger.error('merge_check.failed', {
        ...ids,
        errorName: error instanceof Error ? error.name : typeof error,
        errorMessage: error instanceof Error ? error.message : String(error),
      });
      return buildErrorResult(error);
    }
  };
}
