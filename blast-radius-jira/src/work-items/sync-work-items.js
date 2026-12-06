// @ts-check
/**
 * Making sure every PR that affects teams has its Jira work items:
 *
 *   1. the provider work item, in the API's provider space (e.g. PAY):
 *        - a key in the PR title or branch ("PAY-12: ...") is used if it exists,
 *        - otherwise one is created: "API change: <PR title> (PR #n)";
 *   2. one migration work item per affected team, in that team's space,
 *      assigned to the team owner and linked to the provider work item.
 *
 * Runs inside the web trigger, while Bitbucket waits for the verdict, so:
 *   - it stops starting new work items after `budgetMs`; whatever is missing is
 *     created on the next check (each check picks up where the last one stopped).
 *     A work item's link is always made right after it is created, so links
 *     are never left behind;
 *   - a failure on one work item is logged and the others still go ahead;
 *   - it never throws, and it never changes the verdict. Work items are for
 *     people; the merge check decision depends only on acknowledgements, so a
 *     Jira outage can never make a breaking PR pass.
 *
 * No duplicates: each work item carries a label unique to (PR, team). Before
 * creating, we search for that label, which covers retries and checks whose
 * record save failed after the work item was created.
 *
 * It returns the keys it found or created; the caller saves them on the record.
 */
import { findIssueKey } from '../domain/jira-keys.js';
import {
  APP_LABEL,
  workItemLabel,
  providerSummary,
  providerDescription,
  migrationSummary,
  migrationDescription,
} from './content.js';
import { JiraApiError } from '../jira/jira-api.js';

/** Default time budget. The Bitbucket app gives up after 10 s in total. */
export const DEFAULT_BUDGET_MS = 6_000;

/** @typedef {import('../domain/pr-record.js').PrRecord} PrRecord */
/** @typedef {import('../domain/pr-record.js').TeamState} TeamState */
/** @typedef {ReturnType<typeof import('../jira/jira-api.js').createJiraApi>} JiraApi */
/**
 * @typedef {{
 *   info(event: string, fields?: Record<string, unknown>): void,
 *   warn(event: string, fields?: Record<string, unknown>): void,
 *   error(event: string, fields?: Record<string, unknown>): void,
 * }} Logger
 */

/**
 * A work item key to save on the record. consumerId null = provider work item.
 * @typedef {{ consumerId: string | null, issueKey: string }} AssignedKey
 */

/**
 * @typedef {Object} SyncResult
 * @property {AssignedKey[]} assigned  Keys found or created in this run.
 * @property {number} failures         Work items that could not be created this time.
 * @property {boolean} complete        false when the time budget ran out.
 */

/**
 * Does this record still need any work item?
 * @param {PrRecord} record
 */
export function needsWorkItems(record) {
  if (record.truncated) return false; // too big to analyse: the PR is blocked with a "split it" message
  const active = record.teams.filter((team) => team.active);
  if (active.length === 0) return false;
  return active.some((team) => !team.issueKey) || (!record.providerIssueKey && record.providerProject !== null);
}

/**
 * @param {Object} deps
 * @param {JiraApi} deps.jira
 * @param {Logger} deps.logger
 * @param {() => number} [deps.clock]   Milliseconds; injectable for tests.
 * @param {number} [deps.budgetMs]
 * @returns {(record: PrRecord) => Promise<SyncResult>}
 */
export function createWorkItemSync({ jira, logger, clock = Date.now, budgetMs = DEFAULT_BUDGET_MS }) {
  return async function syncWorkItems(record) {
    const started = clock();
    const outOfTime = () => clock() - started > budgetMs;
    const ids = { repositoryName: record.repositoryName, pullRequestId: record.pullRequestId };

    /** @type {AssignedKey[]} */
    const assigned = [];
    let failures = 0;
    let complete = true;

    /** Work item type per space, looked up once per run. @type {Map<string, Promise<string>>} */
    const issueTypes = new Map();
    /** @param {string} projectKey */
    const issueTypeFor = (projectKey) => {
      if (!issueTypes.has(projectKey)) issueTypes.set(projectKey, jira.getIssueTypeId(projectKey));
      return /** @type {Promise<string>} */ (issueTypes.get(projectKey));
    };

    /**
     * Run one step; log and count a failure instead of throwing.
     * @template T
     * @param {string} step
     * @param {Record<string, unknown>} fields
     * @param {() => Promise<T>} run
     * @returns {Promise<T | null>}
     */
    async function attempt(step, fields, run) {
      try {
        return await run();
      } catch (error) {
        failures += 1;
        logger.error('workitems.step_failed', { ...ids, step, ...fields, ...describeError(error) });
        return null;
      }
    }

    // --- 1. Provider work item ------------------------------------------------
    let providerKey = record.providerIssueKey;
    let providerIsNew = false;

    if (!providerKey && record.providerProject) {
      const providerProject = record.providerProject;
      providerKey = await attempt('provider', { project: providerProject }, async () => {
        // a) "PAY-12" in the PR title or branch, if that work item exists.
        const named = findIssueKey([record.title, record.sourceBranch], providerProject);
        if (named) {
          const existing = await jira.getIssueKey(named);
          if (existing) return existing;
          logger.warn('workitems.named_issue_missing', { ...ids, issueKey: named });
        }
        // b) One we created earlier (found by its label), or c) a new one.
        const label = workItemLabel(record, null);
        const found = await jira.findIssueKeyByLabel(label);
        if (found) return found;
        return jira.createIssue({
          projectKey: providerProject,
          issueTypeId: await issueTypeFor(providerProject),
          summary: providerSummary(record),
          description: providerDescription(record),
          labels: [APP_LABEL, label],
        });
      });
      if (providerKey) {
        providerIsNew = true;
        assigned.push({ consumerId: null, issueKey: providerKey });
      }
    }

    // Migration descriptions mention the provider work item when there is one.
    const withProvider = { ...record, providerIssueKey: providerKey ?? null };

    // --- 2. Migration work items ----------------------------------------------
    for (const team of record.teams) {
      if (!team.active) continue;

      if (team.issueKey) {
        // Created earlier; if the provider work item is new, link it now.
        // (Links are never skipped for time: a skipped link would not be retried.)
        if (providerIsNew && providerKey) {
          const from = team.issueKey;
          const to = providerKey;
          await attempt('link', { team: team.consumerId }, () => jira.linkIssues(from, to));
        }
        continue;
      }

      if (outOfTime()) {
        complete = false;
        break;
      }

      const issueKey = await attempt('migration', { team: team.consumerId, project: team.project }, async () => {
        const label = workItemLabel(record, team.consumerId);
        const found = await jira.findIssueKeyByLabel(label);
        if (found) return found;
        return jira.createIssue({
          projectKey: team.project,
          issueTypeId: await issueTypeFor(team.project),
          summary: migrationSummary(withProvider, team),
          description: migrationDescription(withProvider, team),
          labels: [APP_LABEL, label],
          assigneeAccountId: team.owner,
        });
      });
      if (!issueKey) continue;
      assigned.push({ consumerId: team.consumerId, issueKey });

      if (providerKey) {
        const to = providerKey;
        await attempt('link', { team: team.consumerId }, () => jira.linkIssues(issueKey, to));
      }
    }

    logger.info('workitems.synced', {
      ...ids,
      assigned: assigned.map((a) => a.issueKey),
      failures,
      complete,
      ms: clock() - started,
    });
    return { assigned, failures, complete };
  };
}

/**
 * Log-safe description of an error: status and Jira's short error text, with a
 * hint for the most common setup problem.
 * @param {unknown} error
 */
function describeError(error) {
  if (error instanceof JiraApiError) {
    const hint =
      error.status === 401 || error.status === 403 || error.status === 404
        ? 'The app may not have permission to see or create work items in this space, or the space key in the registry is wrong.'
        : undefined;
    return { errorName: error.name, status: error.status, errorMessage: error.message, details: error.details, ...(hint ? { hint } : {}) };
  }
  return { errorName: error instanceof Error ? error.name : typeof error, errorMessage: error instanceof Error ? error.message : String(error) };
}
