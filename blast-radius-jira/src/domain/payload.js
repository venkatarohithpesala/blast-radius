// @ts-check
/**
 * Validating the message the Bitbucket app sends to the web trigger.
 *
 * The signature proves WHO sent it; this module checks WHAT was sent, so a bug
 * or a future format change can never put bad data into storage or Jira.
 *
 * Format (schemaVersion 1), produced by blast-radius-bitbucket/src/merge-check.js:
 *   {
 *     schemaVersion: 1,
 *     workspace: "{uuid}", repository: "{uuid}", repositoryName: "workspace/repo",
 *     pullRequestId: 2, pullRequestTitle: "...", sourceBranch: "...",
 *     sourceCommit: "abc123", destinationBranch: "main",
 *     contracts: [{ file, status, breakingChangeCount }],
 *     breakingChanges: [{ method, path, kind, detail, contractFile }],
 *     totalBreakingChanges: 4
 *   }
 */
import { toOperation } from './operations.js';

export const SCHEMA_VERSION = 1;
export const MAX_BREAKING_CHANGES = 100;
const MAX_CONTRACTS = 10;

const BRACED_UUID = /^\{[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}$/i;
const REPOSITORY_NAME = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const COMMIT = /^[0-9a-f]{7,64}$/i;
const KIND = /^[a-z_]{1,64}$/;
const CONTRACT_STATUSES = ['added', 'removed', 'modified'];

/**
 * @typedef {Object} IncomingBreakingChange
 * @property {string} method
 * @property {string} path
 * @property {string} kind
 * @property {string} detail
 * @property {string} [subject]   What exactly changed, wording-free (e.g. "response:200|reason").
 *                                Sent by Bitbucket app versions from 8 Dec 2026 on.
 * @property {string} contractFile
 */

/**
 * @typedef {Object} IngestPayload
 * @property {string} workspace
 * @property {string} repository        Repository UUID.
 * @property {string} repositoryName    Lower-case "workspace/repo".
 * @property {number} pullRequestId
 * @property {string} pullRequestTitle
 * @property {string} sourceBranch
 * @property {string} sourceCommit
 * @property {string} destinationBranch
 * @property {Array<{ file: string, status: string, breakingChangeCount: number }>} contracts
 * @property {IncomingBreakingChange[]} breakingChanges
 * @property {number} totalBreakingChanges
 */

/**
 * @param {unknown} input  The parsed JSON body.
 * @returns {{ payload: IngestPayload, errors: [] } | { payload: null, errors: string[] }}
 */
export function validatePayload(input) {
  /** @type {string[]} */
  const errors = [];
  if (!isObject(input)) return { payload: null, errors: ['body must be a JSON object'] };

  if (input.schemaVersion !== SCHEMA_VERSION) errors.push(`schemaVersion must be ${SCHEMA_VERSION}`);
  const workspace = match(input.workspace, BRACED_UUID, 'workspace', errors);
  const repository = match(input.repository, BRACED_UUID, 'repository', errors);
  const repositoryName = match(input.repositoryName, REPOSITORY_NAME, 'repositoryName', errors);
  const sourceCommit = match(input.sourceCommit, COMMIT, 'sourceCommit', errors);

  const pullRequestId = input.pullRequestId;
  if (!Number.isSafeInteger(pullRequestId) || pullRequestId <= 0) errors.push('pullRequestId must be a positive integer');

  const contracts = readList(input.contracts, MAX_CONTRACTS, 'contracts', errors).map((raw, index) => {
    const where = `contracts[${index}]`;
    if (!isObject(raw)) return void errors.push(`${where} must be an object`);
    const file = text(raw.file, 300, `${where}.file`, errors);
    if (!CONTRACT_STATUSES.includes(raw.status)) errors.push(`${where}.status is invalid`);
    if (!Number.isSafeInteger(raw.breakingChangeCount) || raw.breakingChangeCount < 0) {
      errors.push(`${where}.breakingChangeCount must be a non-negative integer`);
    }
    return { file, status: raw.status, breakingChangeCount: raw.breakingChangeCount };
  });

  const breakingChanges = readList(input.breakingChanges, MAX_BREAKING_CHANGES, 'breakingChanges', errors).map(
    (raw, index) => {
      const where = `breakingChanges[${index}]`;
      if (!isObject(raw)) return void errors.push(`${where} must be an object`);
      const operation = toOperation(raw.method, raw.path);
      if (!operation) errors.push(`${where} has an invalid method or path`);
      const kind = match(raw.kind, KIND, `${where}.kind`, errors);
      return {
        method: operation?.method ?? '',
        path: operation?.path ?? '',
        kind: kind ?? '',
        detail: text(raw.detail, 500, `${where}.detail`, errors) ?? '',
        ...(raw.subject === undefined ? {} : { subject: text(raw.subject, 500, `${where}.subject`, errors) ?? '' }),
        contractFile: text(raw.contractFile, 300, `${where}.contractFile`, errors) ?? '',
      };
    },
  );

  const total = input.totalBreakingChanges;
  if (!Number.isSafeInteger(total) || total < breakingChanges.length) {
    errors.push('totalBreakingChanges must be an integer of at least the number of breakingChanges');
  }

  if (errors.length > 0) return { payload: null, errors };
  return {
    payload: {
      workspace: /** @type {string} */ (workspace),
      repository: /** @type {string} */ (repository),
      repositoryName: /** @type {string} */ (repositoryName).toLowerCase(),
      pullRequestId,
      // Optional free text: cut to a safe length rather than rejecting.
      pullRequestTitle: optionalText(input.pullRequestTitle, 255),
      sourceBranch: optionalText(input.sourceBranch, 255),
      sourceCommit: /** @type {string} */ (sourceCommit),
      destinationBranch: optionalText(input.destinationBranch, 255),
      contracts: /** @type {IngestPayload['contracts']} */ (contracts),
      breakingChanges: /** @type {IncomingBreakingChange[]} */ (breakingChanges),
      totalBreakingChanges: total,
    },
    errors: [],
  };
}

// ---------------------------------------------------------------------------
// "Pull request closed" messages

/** The message type the Bitbucket app sends when a pull request is merged or declined. */
export const CLOSED_TYPE = 'pull_request_closed';

/**
 * @typedef {Object} ClosedPayload
 * @property {string} workspace
 * @property {string} repository      Repository UUID.
 * @property {number} pullRequestId
 * @property {'merged' | 'declined'} state
 * @property {Date} closedAt          When Bitbucket says it happened.
 */

/**
 * Validate a "pull request closed" message:
 *   { schemaVersion: 1, type: "pull_request_closed", workspace: "{uuid}",
 *     repository: "{uuid}", pullRequestId: 3, state: "merged" | "declined",
 *     closedAt: "2026-12-09T10:00:00Z" }
 * Messages without `type` are PR checks (validatePayload).
 *
 * @param {unknown} input
 * @returns {{ payload: ClosedPayload, errors: [] } | { payload: null, errors: string[] }}
 */
export function validateClosedPayload(input) {
  /** @type {string[]} */
  const errors = [];
  if (!isObject(input)) return { payload: null, errors: ['body must be a JSON object'] };
  if (input.schemaVersion !== SCHEMA_VERSION) errors.push(`schemaVersion must be ${SCHEMA_VERSION}`);
  if (input.type !== CLOSED_TYPE) errors.push(`type must be ${CLOSED_TYPE}`);
  const workspace = match(input.workspace, BRACED_UUID, 'workspace', errors);
  const repository = match(input.repository, BRACED_UUID, 'repository', errors);
  const pullRequestId = input.pullRequestId;
  if (!Number.isSafeInteger(pullRequestId) || pullRequestId <= 0) errors.push('pullRequestId must be a positive integer');
  if (input.state !== 'merged' && input.state !== 'declined') errors.push('state must be "merged" or "declined"');
  const closedAt = typeof input.closedAt === 'string' && input.closedAt.length <= 40 ? new Date(input.closedAt) : null;
  if (!closedAt || Number.isNaN(closedAt.getTime())) errors.push('closedAt must be an ISO date');

  if (errors.length > 0) return { payload: null, errors };
  return {
    payload: {
      workspace: /** @type {string} */ (workspace),
      repository: /** @type {string} */ (repository),
      pullRequestId,
      state: input.state,
      closedAt: /** @type {Date} */ (closedAt),
    },
    errors: [],
  };
}

// ---------------------------------------------------------------------------

/**
 * @param {unknown} value
 * @param {RegExp} pattern
 * @param {string} name
 * @param {string[]} errors
 * @returns {string | null}
 */
function match(value, pattern, name, errors) {
  if (typeof value === 'string' && pattern.test(value)) return value;
  errors.push(`${name} is missing or invalid`);
  return null;
}

/**
 * @param {unknown} value
 * @param {number} max
 * @param {string} name
 * @param {string[]} errors
 * @returns {unknown[]}
 */
function readList(value, max, name, errors) {
  if (!Array.isArray(value)) {
    errors.push(`${name} must be a list`);
    return [];
  }
  if (value.length > max) {
    errors.push(`${name} has more than ${max} entries`);
    return [];
  }
  return value;
}

/**
 * Required string, at most `max` characters.
 * @param {unknown} value
 * @param {number} max
 * @param {string} name
 * @param {string[]} errors
 * @returns {string | null}
 */
function text(value, max, name, errors) {
  if (typeof value === 'string' && value.length > 0 && value.length <= max) return value;
  errors.push(`${name} must be text of 1–${max} characters`);
  return null;
}

/**
 * Optional string, cut to `max` characters; anything else becomes "".
 * @param {unknown} value
 * @param {number} max
 */
function optionalText(value, max) {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

/**
 * @param {unknown} value
 * @returns {value is Record<string, any>}
 */
function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
