// @ts-check
/**
 * Work out which API contract changes a pull request makes.
 *
 * Steps:
 *   1. Read the PR to get its latest commit and the target branch's latest commit.
 *   2. Find the merge base (where the branch split off), so we only see
 *      changes made on this branch, not later changes on main.
 *   3. List changed files and keep the ones that look like OpenAPI contracts.
 *   4. For each, fetch the "before" (merge base) and "after" (PR) versions
 *      and compare them with the breaking-change classifier.
 *
 * The Bitbucket client is passed in, so this is tested with a fake client.
 */
import { findBreakingChanges } from './contract/find-breaking-changes.js';
import { isContractFile, parseContract, ContractParseError } from './contract/parse-contract.js';
import { findOperationLines } from './report/operation-lines.js';

/** Checking more contract files than this in one PR is refused (fail closed). */
export const MAX_CONTRACT_FILES = 10;

/** @typedef {import('./bitbucket/bitbucket-client.js').RepoRef} RepoRef */
/** @typedef {import('./bitbucket/bitbucket-client.js').PullRequestInfo} PullRequestInfo */
/** @typedef {ReturnType<typeof import('./bitbucket/bitbucket-client.js').createBitbucketClient>} BitbucketClient */
/** @typedef {import('./contract/find-breaking-changes.js').BreakingChange} BreakingChange */

/**
 * @typedef {BreakingChange & { contractFile: string }} FileBreakingChange
 */

/**
 * @typedef {Object} ContractResult
 * @property {string} file                         Path shown to people (new path if renamed).
 * @property {'added'|'removed'|'modified'} status
 * @property {number} breakingChangeCount
 */

/**
 * @typedef {Object} PullRequestAnalysis
 * @property {PullRequestInfo} pullRequest
 * @property {string} mergeBase
 * @property {ContractResult[]} contracts          Contract files the PR touches.
 * @property {FileBreakingChange[]} breakingChanges
 * @property {string[]} problems   Reasons the check can't pass (e.g. the new contract is invalid).
 * @property {string[]} notes      Informational only (e.g. old version unreadable, skipped).
 * @property {Record<string, OperationLines>} operationLines
 *           Per contract file: the line of each operation in the PR's version
 *           (for the PR report's line annotations). Not sent to Jira.
 */

/** @typedef {import('./report/operation-lines.js').OperationLines} OperationLines */

/**
 * @param {BitbucketClient} client
 * @param {RepoRef} ref
 * @param {number} pullRequestId
 * @returns {Promise<PullRequestAnalysis>}
 */
export async function analysePullRequest(client, ref, pullRequestId) {
  const pullRequest = await client.getPullRequest(ref, pullRequestId);
  const mergeBase = await client.getMergeBase(ref, pullRequest.sourceCommit, pullRequest.destinationCommit);
  const changedFiles = await client.listChangedFiles(ref, pullRequest.sourceCommit, mergeBase);

  // Keep only the contract paths of each changed file.
  const contractFiles = changedFiles
    .map((file) => file.paths.filter(isContractFile))
    .filter((paths) => paths.length > 0);

  /** @type {PullRequestAnalysis} */
  const analysis = { pullRequest, mergeBase, contracts: [], breakingChanges: [], problems: [], notes: [], operationLines: {} };

  if (contractFiles.length > MAX_CONTRACT_FILES) {
    analysis.problems.push(
      `This PR changes ${contractFiles.length} contract files; Blast Radius checks at most ${MAX_CONTRACT_FILES}. Split the PR.`,
    );
    return analysis;
  }

  // Fetch and compare all contract files at the same time.
  const results = await Promise.all(
    contractFiles.map((paths) => analyseContractFile(client, ref, paths, mergeBase, pullRequest.sourceCommit)),
  );

  for (const result of results) {
    if (!result) continue;
    analysis.contracts.push({
      file: result.file,
      status: result.status,
      breakingChangeCount: result.breakingChanges.length,
    });
    analysis.breakingChanges.push(...result.breakingChanges.map((change) => ({ ...change, contractFile: result.file })));
    if (result.lines) analysis.operationLines[result.file] = result.lines;
    if (result.problem) analysis.problems.push(result.problem);
    if (result.note) analysis.notes.push(result.note);
  }
  return analysis;
}

/**
 * Compare one contract file between the merge base and the PR.
 *
 * `paths` has one entry, or two for a rename. Instead of trusting which path
 * is "old", we look the file up at each commit: whichever path exists at the
 * merge base is the before version, whichever exists in the PR is the after.
 *
 * @param {BitbucketClient} client
 * @param {RepoRef} ref
 * @param {string[]} paths
 * @param {string} baseCommit
 * @param {string} headCommit
 */
async function analyseContractFile(client, ref, paths, baseCommit, headCommit) {
  const [before, after] = await Promise.all([
    findFirstExisting(client, ref, baseCommit, paths),
    findFirstExisting(client, ref, headCommit, paths),
  ]);
  if (!before && !after) return null; // Not present on either side; nothing to compare.

  const file = after?.path ?? before?.path ?? paths[0];
  /** @type {'added'|'removed'|'modified'} */
  const status = !before ? 'added' : !after ? 'removed' : 'modified';

  /** @type {{ file: string, status: typeof status, breakingChanges: BreakingChange[], lines?: OperationLines, problem?: string, note?: string }} */
  const result = { file, status, breakingChanges: [], ...(after ? { lines: findOperationLines(after.text) } : {}) };

  // The NEW version must be readable: a broken contract is itself a problem.
  let afterSpec = null;
  if (after) {
    try {
      afterSpec = parseContract(after.text, after.path);
    } catch (error) {
      if (isUnsupported(error)) return { ...result, note: describeError(error) };
      return { ...result, problem: `${file} can't be read: ${describeError(error)}` };
    }
  }
  if (!before) return result; // A brand-new contract can't break existing clients.

  // If the OLD version can't be read, there's nothing trustworthy to compare against.
  let beforeSpec;
  try {
    beforeSpec = parseContract(before.text, before.path);
  } catch (error) {
    return { ...result, note: `Skipped ${file}: the previous version can't be read (${describeError(error)})` };
  }

  // A deleted contract is compared against an empty one: every operation is removed.
  const breakingChanges = findBreakingChanges(beforeSpec, afterSpec ?? { paths: {} });
  return { ...result, breakingChanges };
}

/**
 * @param {BitbucketClient} client
 * @param {RepoRef} ref
 * @param {string} commit
 * @param {string[]} paths
 * @returns {Promise<{ path: string, text: string } | null>}
 */
async function findFirstExisting(client, ref, commit, paths) {
  for (const path of paths) {
    const text = await client.getFileAt(ref, commit, path);
    if (text !== null) return { path, text };
  }
  return null;
}

/** @param {unknown} error */
function isUnsupported(error) {
  return error instanceof ContractParseError && error.reason === 'unsupported_version';
}

/** @param {unknown} error */
function describeError(error) {
  return error instanceof Error ? error.message : String(error);
}
