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
 * Each work item is also tagged with a hidden issue property (ISSUE_PROPERTY):
 * the Blast Radius panel is shown only on work items carrying it. Work items
 * created before tagging existed get tagged on the next check.
 *
 * Runs inside the web trigger, while Bitbucket waits for the verdict, so:
 *   - it stops starting new work items after `budgetMs`; whatever is missing is
 *     done on the next check (each check picks up where the last one stopped).
 *     A work item's link and tag are always made right after it is created, so
 *     they are never left behind;
 *   - a failure on one work item is logged and the others still go ahead;
 *   - it never throws, and it never changes the verdict. Work items are for
 *     people; the merge check decision depends only on acknowledgements, so a
 *     Jira outage can never make a breaking PR pass.
 *
 * No duplicates: each work item carries an id unique to (PR, team), in its
 * hidden tag (content.js → workItemRef). Before creating, we search for that
 * id, which covers retries and checks whose
 * record save failed after the work item was created.
 *
 * It returns the keys and ids it found or created; the caller saves them.
 */
import { findIssueKey } from '../domain/jira-keys.js';
import {
  APP_LABEL,
  workItemRef,
  providerSummary,
  providerDescription,
  migrationSummary,
  migrationDescription,
} from './content.js';
import { JiraApiError } from '../jira/jira-api.js';

/** Default time budget. The Bitbucket app gives up after 10 s in total. */
export const DEFAULT_BUDGET_MS = 6_000;

/**
 * The hidden issue property on every Blast Radius work item. The manifest's
 * display condition for the panel checks for it, so keep the two in sync.
 */
export const ISSUE_PROPERTY = 'blast-radius';

/** @typedef {import('../domain/pr-record.js').PrRecord} PrRecord */
/** @typedef {import('../domain/pr-record.js').TeamState} TeamState */
/** @typedef {import('../jira/jira-api.js').IssueRef} IssueRef */
/** @typedef {ReturnType<typeof import('../jira/jira-api.js').createJiraApi>} JiraApi */
/**
 * @typedef {{
 *   info(event: string, fields?: Record<string, unknown>): void,
 *   warn(event: string, fields?: Record<string, unknown>): void,
 *   error(event: string, fields?: Record<string, unknown>): void,
 * }} Logger
 */

/**
 * A work item to save on the record. consumerId null = provider work item.
 * issueId is null while the work item is not tagged yet (retried next check).
 * @typedef {{ consumerId: string | null, issueKey: string, issueId: string | null }} AssignedKey
 */

/**
 * @typedef {Object} SyncResult
 * @property {AssignedKey[]} assigned  Work items found, created or tagged in this run.
 * @property {number} failures         Steps that failed this time (retried next check).
 * @property {boolean} complete        false when the time budget ran out.
 */

/**
 * Does this record still need any work item (or a tag on one)?
 * @param {PrRecord} record
 */
export function needsWorkItems(record) {
  if (record.truncated) return false; // too big to analyse: the PR is blocked with a "split it" message
  const active = record.teams.filter((team) => team.active);
  if (active.length === 0) return false;
  const providerMissing = record.providerProject !== null && (!record.providerIssueKey || !record.providerIssueId);
  return providerMissing || active.some((team) => !team.issueKey || !team.issueId);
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

    /**
     * Tag a work item so the panel shows on it, and record it as assigned.
     * Without a successful tag the id is left null, so the next check retries.
     * @param {string | null} consumerId
     * @param {IssueRef} ref
     */
    async function tagAndAssign(consumerId, ref) {
      const tagged = await attempt('tag', { issueKey: ref.key }, () =>
        jira.setIssueProperty(ref.id, ISSUE_PROPERTY, tagFor(consumerId)).then(() => true),
      );
      assigned.push({ consumerId, issueKey: ref.key, issueId: tagged ? ref.id : null });
    }

    /**
     * The hidden tag on a work item: shows the panel (manifest display
     * condition) and holds the id used to find it again (searchable).
     * @param {string | null} consumerId
     */
    function tagFor(consumerId) {
      return { version: 1, role: consumerId === null ? 'provider' : 'migration', ref: workItemRef(record, consumerId) };
    }

    /**
     * Find a work item we created earlier (by its id), or create it.
     * @param {string | null} consumerId
     * @param {string} projectKey
     * @param {() => { summary: string, description: object, assigneeAccountId?: string }} content
     * @returns {Promise<IssueRef>}
     */
    async function findOrCreate(consumerId, projectKey, content) {
      const found = await jira.findWorkItemByRef(ISSUE_PROPERTY, workItemRef(record, consumerId));
      if (found) return found;
      return jira.createIssue({
        projectKey,
        issueTypeId: await issueTypeFor(projectKey),
        // Only the readable label; the id lives in the hidden tag, set in the
        // same request so the work item can always be found again.
        labels: [APP_LABEL],
        properties: [{ key: ISSUE_PROPERTY, value: tagFor(consumerId) }],
        ...content(),
      });
    }

    // --- 1. Provider work item ------------------------------------------------
    /** @type {IssueRef | null} */
    let provider = null;
    let providerIsNew = false;

    if (record.providerIssueKey && record.providerIssueId) {
      provider = { key: record.providerIssueKey, id: record.providerIssueId };
    } else if (record.providerIssueKey) {
      // Created before tagging existed: look up its id and tag it.
      const key = record.providerIssueKey;
      provider = await attempt('provider_upgrade', { issueKey: key }, () => jira.getIssue(key));
      if (provider) await tagAndAssign(null, provider);
    } else if (record.providerProject) {
      const providerProject = record.providerProject;
      provider = await attempt('provider', { project: providerProject }, async () => {
        // a) "PAY-12" in the PR title or branch, if that work item exists.
        const named = findIssueKey([record.title, record.sourceBranch], providerProject);
        if (named) {
          const existing = await jira.getIssue(named);
          if (existing) return existing;
          logger.warn('workitems.named_issue_missing', { ...ids, issueKey: named });
        }
        // b) One we created earlier (found by its id), or c) a new one.
        return findOrCreate(null, providerProject, () => ({
          summary: providerSummary(record),
          description: providerDescription(record),
        }));
      });
      if (provider) {
        providerIsNew = true;
        await tagAndAssign(null, provider);
      }
    }

    // Migration descriptions mention the provider work item when there is one.
    const withProvider = { ...record, providerIssueKey: provider?.key ?? null };

    /**
     * Link a team's work item to the provider work item (if there is one).
     * @param {TeamState} team
     * @param {string} issueKey
     */
    const linkToProvider = async (team, issueKey) => {
      if (!provider) return;
      const to = provider.key;
      await attempt('link', { team: team.consumerId }, () => jira.linkIssues(issueKey, to));
    };

    // --- 2. Migration work items ----------------------------------------------
    for (const team of record.teams) {
      if (!team.active) continue;

      if (team.issueKey && team.issueId) {
        // Done earlier; if the provider work item is new, link it now.
        // (Links are never skipped for time: a skipped link would not be retried.)
        if (providerIsNew) await linkToProvider(team, team.issueKey);
        continue;
      }

      if (outOfTime()) {
        complete = false;
        break;
      }

      if (team.issueKey) {
        // Created before tagging existed: look up its id and tag it.
        const key = team.issueKey;
        const existing = await attempt('migration_upgrade', { team: team.consumerId, issueKey: key }, () => jira.getIssue(key));
        if (existing) await tagAndAssign(team.consumerId, existing);
        if (providerIsNew) await linkToProvider(team, key);
        continue;
      }

      const created = await attempt('migration', { team: team.consumerId, project: team.project }, () =>
        findOrCreate(team.consumerId, team.project, () => ({
          summary: migrationSummary(withProvider, team),
          description: migrationDescription(withProvider, team),
          assigneeAccountId: team.owner,
        })),
      );
      if (!created) continue;
      await tagAndAssign(team.consumerId, created);
      await linkToProvider(team, created.key);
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
