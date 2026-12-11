// @ts-check
/**
 * The admin page's "Try it" tab: see Blast Radius work without Bitbucket.
 *
 *   1. setUp      – add a sample API and two sample teams to the registry, in a
 *                   space the admin picks; the admin owns both teams.
 *   2. preview    – edit the sample contract and see what breaks, for whom.
 *   3. openPullRequest – a "sample pull request" with that edit. It runs the
 *                   SAME code a real Bitbucket pull request runs:
 *                     contract checker (contract/find-breaking-changes.js)
 *                     → payload validation (domain/payload.js)
 *                     → check processor (checks/check-processor.js): affected
 *                       teams, PR record, real Jira work items, verdict.
 *   4. (the admin acknowledges in the work item panel or in Rovo, as usual)
 *   5. closePullRequest – merge or decline it, like Bitbucket would report.
 *   6. reset      – remove the sample from the registry and forget its pull
 *                   requests. Work items already created stay in Jira (the app
 *                   never deletes people's work items); their panel goes quiet.
 *                   Sample PR numbers keep counting up after a reset, so a new
 *                   sample PR never picks up an old one's work items.
 *
 * Every dependency is passed in (storage, Jira, clock), so this is unit tested.
 * Errors the admin can fix come back as { ok: false, errors: [message] };
 * anything unexpected is thrown and handled by src/admin.js.
 */
import { validatePayload, MAX_BREAKING_CHANGES } from '../domain/payload.js';
import { buildVerdict } from '../domain/verdict.js';
import { isAcknowledged, isOpen } from '../domain/pr-record.js';
import { needsWorkItems } from '../work-items/sync-work-items.js';
import { parseContract, ContractParseError } from '../contract/parse-contract.js';
import { findBreakingChanges } from '../contract/find-breaking-changes.js';
import { checkContractChange } from '../rovo/queries.js';
import {
  SAMPLE_API_ID,
  SAMPLE_CONTRACT,
  SAMPLE_CONTRACT_FILE,
  SAMPLE_EDITS,
  SAMPLE_REPOSITORY,
  SAMPLE_REPOSITORY_UUID,
  SAMPLE_WORKSPACE_UUID,
  applySampleEdit,
  isSampleRecord,
  sampleSpace,
  withSample,
  withoutSample,
} from './sample-data.js';

/** An edited contract larger than this is refused (the sample is ~3 KB). */
export const MAX_CONTRACT_CHARS = 100_000;
/** The tab lists at most this many sample pull requests, newest first. */
export const MAX_LISTED_PULL_REQUESTS = 10;
/** Longest pull request title kept (Bitbucket allows 255; shorter reads better). */
const MAX_TITLE_LENGTH = 120;
/** Jira space key, e.g. "KAN". */
const PROJECT_KEY = /^[A-Z][A-Z0-9_]{1,9}$/;
/**
 * A sample check that stopped at the work item time budget (slow Jira) is run
 * once more right away, like a re-run in Bitbucket, so the person sees the
 * work items without having to click again.
 */
const EXTRA_RUNS = 1;

/** @typedef {ReturnType<typeof import('../storage/stores.js').createStores>} Stores */
/** @typedef {ReturnType<typeof import('../checks/check-processor.js').createCheckProcessor>} CheckProcessor */
/** @typedef {import('../domain/pr-record.js').PrRecord} PrRecord */

/**
 * @typedef {{
 *   info(event: string, fields?: Record<string, unknown>): void,
 *   warn(event: string, fields?: Record<string, unknown>): void,
 *   error(event: string, fields?: Record<string, unknown>): void,
 * }} Logger
 */

/**
 * One sample pull request, as the tab shows it.
 * @typedef {Object} SamplePullRequestView
 * @property {number} id
 * @property {string} title
 * @property {'open' | 'merged' | 'declined'} state
 * @property {'blocked' | 'passed'} verdict   What the Bitbucket check would say now.
 * @property {string} message                 The check's message, word for word.
 * @property {string | null} providerWorkItem
 * @property {Array<{ team: string, workItem: string | null, acknowledged: boolean }>} teams
 * @property {string[]} mergedBeforeAcknowledgement  Teams that hadn't acknowledged when it was merged.
 */

/**
 * @param {Object} deps
 * @param {Stores} deps.stores
 * @param {CheckProcessor} deps.checks   Wired with real Jira work item creation.
 * @param {() => Promise<Array<{ key: string, name: string }>>} deps.listSpaces
 *        Spaces where the sample work items can be created.
 * @param {() => Date} deps.now
 * @param {Logger} deps.logger
 * @param {() => string} deps.randomCommit  A fake commit hash (hex), for the sample payload.
 */
export function createDemoActions({ stores, checks, listSpaces, now, logger, randomCommit }) {
  /** Every sample PR record, newest (highest number) first. */
  async function sampleRecords() {
    const records = await stores.listRecords();
    return records.filter(isSampleRecord).sort((a, b) => b.pullRequestId - a.pullRequestId);
  }

  /** The registry, and an error message if the sample isn't set up yet. */
  async function registryWithSample() {
    const registry = await stores.getRegistry();
    return { registry, missing: sampleSpace(registry) === null ? 'Add the sample data first (step 1).' : null };
  }

  return {
    /**
     * Everything the tab needs to draw itself.
     */
    async status() {
      const registry = await stores.getRegistry();
      const records = await sampleRecords();
      return {
        ok: true,
        space: sampleSpace(registry),
        sampleContract: SAMPLE_CONTRACT,
        edits: SAMPLE_EDITS.map(({ id, label, title, description }) => ({
          id,
          label,
          title,
          description,
          contract: applySampleEdit(id),
        })),
        pullRequests: records.slice(0, MAX_LISTED_PULL_REQUESTS).map(toView),
      };
    },

    /** Spaces the admin can pick for the sample. */
    async spaces() {
      return { ok: true, spaces: await listSpaces() };
    },

    /**
     * Add the sample to the registry (or move it to another space).
     * Real registry entries are never changed.
     * @param {unknown} projectKey
     * @param {string} accountId  The admin: owner of both sample teams.
     */
    async setUp(projectKey, accountId) {
      if (typeof projectKey !== 'string' || !PROJECT_KEY.test(projectKey)) {
        return { ok: false, errors: ['Pick a space for the sample work items.'] };
      }
      // Only a space from the offered list: one where work items can be created.
      const spaces = await listSpaces();
      if (!spaces.some((space) => space.key === projectKey)) {
        return { ok: false, errors: [`Blast Radius can't create work items in space ${projectKey}, or it doesn't exist. Pick another space.`] };
      }
      const result = withSample(await stores.getRegistry(), projectKey, accountId);
      if (!result.registry) return { ok: false, errors: result.errors };
      await stores.saveRegistry(result.registry);
      logger.info('demo.set_up', { projectKey, accountId });
      return { ok: true, space: projectKey };
    },

    /**
     * What would break, for whom, without creating anything.
     * Uses the same function as the Rovo / MCP "check contract change" tool.
     * @param {unknown} contract  The edited sample contract (OpenAPI YAML or JSON).
     */
    async preview(contract) {
      const { registry, missing } = await registryWithSample();
      if (missing) return { ok: false, errors: [missing] };
      const problem = contractProblem(contract);
      if (problem) return { ok: false, errors: [problem] };
      const result = checkContractChange(registry, { beforeSpec: SAMPLE_CONTRACT, afterSpec: contract, api: SAMPLE_API_ID });
      if ('error' in result) return { ok: false, errors: [result.error] };
      return {
        ok: true,
        totalBreakingChanges: result.totalBreakingChanges,
        breakingChanges: result.breakingChanges,
        affectedTeams: result.affectedTeams.map((team) => ({ team: team.team, changes: team.changes.length })),
        verdictPreview: result.verdictPreview,
      };
    },

    /**
     * Open a sample pull request with the edited contract and run the check.
     * @param {unknown} contract
     * @param {unknown} title
     */
    async openPullRequest(contract, title) {
      const { missing } = await registryWithSample();
      if (missing) return { ok: false, errors: [missing] };
      const problem = contractProblem(contract);
      if (problem) return { ok: false, errors: [problem] };

      // 1. The contract checker, exactly as the Bitbucket merge check runs it.
      /** @type {Array<import('../domain/payload.js').IncomingBreakingChange>} */
      let breakingChanges;
      try {
        const before = parseContract(SAMPLE_CONTRACT, SAMPLE_CONTRACT_FILE);
        const after = parseContract(/** @type {string} */ (contract), SAMPLE_CONTRACT_FILE);
        breakingChanges = findBreakingChanges(before, after).map((change) => ({ ...change, contractFile: SAMPLE_CONTRACT_FILE }));
      } catch (error) {
        if (error instanceof ContractParseError) return { ok: false, errors: [`The contract could not be read: ${error.message}`] };
        throw error;
      }

      // 2. Like Bitbucket: with no breaking changes, Jira isn't asked at all.
      if (breakingChanges.length === 0) {
        return {
          ok: true,
          verdict: 'passed',
          message: 'No breaking API changes. The check passes and no team is asked to do anything.',
          pullRequest: null,
        };
      }

      // 3. The same payload the Bitbucket app sends, through the same validator.
      // Numbers are never reused, even after a reset, just like Bitbucket: a
      // work item is found again by (repository, PR number, team), so a reused
      // number would pick up the work items of an earlier, reset sample PR.
      const records = await sampleRecords();
      const pullRequestId = Math.max(records[0]?.pullRequestId ?? 0, await stores.getLastSamplePullRequest()) + 1;
      await stores.saveLastSamplePullRequest(pullRequestId);
      const { payload, errors } = validatePayload({
        schemaVersion: 1,
        workspace: SAMPLE_WORKSPACE_UUID,
        repository: SAMPLE_REPOSITORY_UUID,
        repositoryName: SAMPLE_REPOSITORY,
        pullRequestId,
        pullRequestTitle: cleanTitle(title),
        sourceBranch: `sample/change-${pullRequestId}`,
        sourceCommit: randomCommit(),
        destinationBranch: 'main',
        contracts: [{ file: SAMPLE_CONTRACT_FILE, status: 'modified', breakingChangeCount: breakingChanges.length }],
        breakingChanges: breakingChanges.slice(0, MAX_BREAKING_CHANGES),
        totalBreakingChanges: breakingChanges.length,
      });
      if (!payload) {
        // Can't happen with the checker's own output; logged in case it ever does.
        logger.error('demo.invalid_payload', { errors: errors.slice(0, 10) });
        return { ok: false, errors: ['Blast Radius could not build the sample pull request. Check the app logs.'] };
      }

      // 4. The check processor: affected teams, record, Jira work items, verdict.
      let { record } = await checks.runCheck(payload);
      for (let run = 0; run < EXTRA_RUNS && isOpen(record) && needsWorkItems(record); run += 1) {
        ({ record } = await checks.runCheck(payload));
      }
      logger.info('demo.pull_request_opened', { pullRequestId, breakingChanges: breakingChanges.length });
      const view = toView(record);
      return { ok: true, verdict: view.verdict, message: view.message, pullRequest: view };
    },

    /**
     * Merge or decline a sample pull request, as Bitbucket would report it.
     * @param {unknown} pullRequestId
     * @param {unknown} state  "merged" | "declined"
     */
    async closePullRequest(pullRequestId, state) {
      if (state !== 'merged' && state !== 'declined') return { ok: false, errors: ['Choose merge or decline.'] };
      if (!Number.isSafeInteger(pullRequestId) || /** @type {number} */ (pullRequestId) <= 0) {
        return { ok: false, errors: ['That sample pull request does not exist.'] };
      }
      const id = /** @type {number} */ (pullRequestId);
      const existing = await stores.getRecord(SAMPLE_REPOSITORY_UUID, id);
      if (!existing) return { ok: false, errors: ['That sample pull request does not exist (was the sample reset?).'] };
      if (!isOpen(existing)) return { ok: false, errors: [`Sample PR #${id} is already ${existing.state}.`] };

      const { record } = await checks.closePullRequest({
        workspace: SAMPLE_WORKSPACE_UUID,
        repository: SAMPLE_REPOSITORY_UUID,
        pullRequestId: id,
        state,
        closedAt: now(),
      });
      logger.info('demo.pull_request_closed', { pullRequestId: id, state });
      return { ok: true, pullRequest: record ? toView(record) : null };
    },

    /**
     * Remove the sample: its registry entries, pull request records, work item
     * links and reminder counts. Real data is never touched.
     * @param {string} accountId
     */
    async reset(accountId) {
      const records = await sampleRecords();
      // Remember the highest number first, so numbering continues after the
      // reset (see openPullRequest). Covers records made before the counter existed.
      const highest = records[0]?.pullRequestId ?? 0;
      if (highest > (await stores.getLastSamplePullRequest())) await stores.saveLastSamplePullRequest(highest);
      /** @type {string[]} */
      const workItemsKept = [];
      for (const record of records) {
        for (const team of record.teams) {
          if (team.issueId) await stores.deleteIssueLink(team.issueId);
          if (team.issueKey) workItemsKept.push(team.issueKey);
          await stores.deleteReminder(record.repository, record.pullRequestId, team.consumerId);
        }
        if (record.providerIssueId) await stores.deleteIssueLink(record.providerIssueId);
        if (record.providerIssueKey) workItemsKept.push(record.providerIssueKey);
        await stores.deleteRecord(record.repository, record.pullRequestId);
      }
      const registry = await stores.getRegistry();
      if (sampleSpace(registry) !== null) await stores.saveRegistry(withoutSample(registry));
      logger.info('demo.reset', { accountId, pullRequests: records.length, workItemsKept: workItemsKept.length });
      return { ok: true, removedPullRequests: records.length, workItemsKept };
    },
  };
}

/**
 * Why an edited contract can't be used, or null if it can.
 * @param {unknown} contract
 * @returns {string | null}
 */
function contractProblem(contract) {
  if (typeof contract !== 'string' || contract.trim() === '') return 'The contract is empty. Pick a change or edit the contract.';
  if (contract.length > MAX_CONTRACT_CHARS) return `The contract is too long (over ${MAX_CONTRACT_CHARS.toLocaleString('en')} characters).`;
  return null;
}

/**
 * A tidy one-line title, or a default.
 * @param {unknown} title
 */
function cleanTitle(title) {
  const text = typeof title === 'string' ? title.replace(/\s+/g, ' ').trim() : '';
  return (text || 'Change the sample Payments API').slice(0, MAX_TITLE_LENGTH);
}

/**
 * @param {PrRecord} record
 * @returns {SamplePullRequestView}
 */
function toView(record) {
  const verdict = buildVerdict(record);
  return {
    id: record.pullRequestId,
    title: record.title,
    state: record.state ?? 'open',
    verdict: verdict.verdict,
    message: verdict.message,
    providerWorkItem: record.providerIssueKey ?? null,
    teams: record.teams
      .filter((team) => team.active)
      .map((team) => ({ team: team.team, workItem: team.issueKey, acknowledged: isAcknowledged(team) })),
    mergedBeforeAcknowledgement: record.closedWithoutAcknowledgement ?? [],
  };
}
