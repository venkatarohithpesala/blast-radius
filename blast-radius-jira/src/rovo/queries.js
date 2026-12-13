// @ts-check
/**
 * The answers behind the Rovo agent and the MCP tools. Pure functions over the
 * registry and the stored PR records: no Forge, no Jira calls, fully unit tested.
 *
 *   whoConsumes              "Who uses POST /refunds?"
 *   impactOfChange           "What breaks if we change these operations?"
 *   checkContractChange      "Here is the spec before and after my edit, what breaks, for whom?"
 *   draftMigrationNote       "Draft a migration note for Ledger"
 *   pendingAcknowledgements  "What do I need to acknowledge?"
 *
 * Plus the helpers behind the one action that changes something,
 * "acknowledge-change" (findWorkItem, acknowledgementAnswer); the change itself
 * is made by the panel's tested acknowledge logic (src/rovo/actions.js).
 *
 * Every answer has a one-line `summary` (the agent can quote it) plus the
 * structured facts it is based on. Lists are capped so answers stay small.
 * Errors are returned as { error } with a message written for the person
 * asking, never thrown.
 */
import { operationKey, parseOperation, formatOperation } from '../domain/operations.js';
import { findAffectedTeams } from '../domain/impact.js';
import { isAcknowledged, isOpen } from '../domain/pr-record.js';
import { buildVerdict } from '../domain/verdict.js';
import { parseContract, ContractParseError } from '../contract/parse-contract.js';
import { findBreakingChanges } from '../contract/find-breaking-changes.js';
import { HTTP_METHODS, isObject } from '../contract/openapi-utils.js';
import { pullRequestUrl } from '../work-items/content.js';
import { isSampleRecord } from '../demo/sample-data.js';

/** Caps that keep tool answers small enough for an AI agent to read well. */
export const LIMITS = Object.freeze({ operations: 20, teams: 50, pullRequests: 5, changes: 50, items: 25 });

/** @typedef {import('../domain/registry.js').Registry} Registry */
/** @typedef {import('../domain/registry.js').Api} Api */
/** @typedef {import('../domain/registry.js').Consumer} Consumer */
/** @typedef {import('../domain/pr-record.js').PrRecord} PrRecord */
/** @typedef {import('../domain/pr-record.js').TeamState} TeamState */
/** @typedef {import('../domain/payload.js').IncomingBreakingChange} IncomingBreakingChange */

/**
 * An operation to look for. method null = any method on that path.
 * @typedef {{ method: string | null, path: string }} OperationPattern
 */

// ---------------------------------------------------------------------------
// Reading what the person typed

/**
 * Read a list of operations: "POST /refunds, GET /refunds/{id}" or one per
 * line. A bare path ("/refunds") means every method on that path.
 * AI clients sometimes send a JSON list ('["POST /refunds"]') or wrap an
 * operation in quotes or backticks; those are accepted too.
 * @param {unknown} text
 * @returns {{ patterns: OperationPattern[], invalid: string[] }}
 */
export function parseOperationList(text) {
  const entries = splitEntries(text)
    .map((entry) => entry.trim().replace(/^["'`]+|["'`]+$/g, '').trim())
    .filter(Boolean);
  /** @type {OperationPattern[]} */
  const patterns = [];
  /** @type {string[]} */
  const invalid = [];
  for (const entry of entries.slice(0, LIMITS.operations)) {
    const full = parseOperation(entry);
    if (full) patterns.push(full);
    else if (/^\/\S*$/.test(entry)) patterns.push({ method: null, path: entry });
    else invalid.push(entry);
  }
  return { patterns, invalid };
}

/**
 * The separate entries of an operations input, before cleaning.
 * @param {unknown} text
 * @returns {string[]}
 */
function splitEntries(text) {
  if (Array.isArray(text)) return text.filter((item) => typeof item === 'string');
  if (typeof text !== 'string') return [];
  const trimmed = text.trim();
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    try {
      const list = JSON.parse(trimmed);
      if (Array.isArray(list)) return list.filter((item) => typeof item === 'string');
    } catch {
      // Not JSON (e.g. "[POST /refunds]"): drop the brackets and read it as text.
    }
    return trimmed.slice(1, -1).split(/[,;\n]+/);
  }
  return trimmed.split(/[,;\n]+/);
}

/**
 * Does a pattern match an operation ("POST /refunds" or { method, path })?
 * Path parameters match whatever their names: {id} = {refundId}.
 * @param {OperationPattern} pattern
 * @param {{ method: string, path: string }} operation
 */
export function matchesPattern(pattern, operation) {
  const [patternMethod, patternPath] = splitKey(operationKey({ method: pattern.method ?? 'GET', path: pattern.path }));
  const [method, path] = splitKey(operationKey(operation));
  return patternPath === path && (pattern.method === null || patternMethod === method);
}

/** @param {OperationPattern} pattern */
function describePattern(pattern) {
  return pattern.method ? `${pattern.method} ${pattern.path}` : `any method on ${pattern.path}`;
}

/** @param {string} key */
function splitKey(key) {
  const space = key.indexOf(' ');
  return [key.slice(0, space), key.slice(space + 1)];
}

/**
 * Which registered APIs the person means: by id, name or repository
 * (case-insensitive). Nothing typed = all APIs.
 * @param {Registry} registry
 * @param {unknown} text
 * @returns {Api[]}
 */
export function findApis(registry, text) {
  const wanted = typeof text === 'string' ? text.trim().toLowerCase() : '';
  if (!wanted) return registry.apis;
  const exact = registry.apis.filter((api) => [api.id, api.name.toLowerCase(), api.repository].includes(wanted));
  return exact.length > 0 ? exact : registry.apis.filter((api) => api.name.toLowerCase().includes(wanted));
}

/**
 * The team the person means: by team name, id or Jira space key (case-insensitive).
 * @param {Registry} registry
 * @param {unknown} text
 * @returns {Consumer | null}
 */
export function findTeam(registry, text) {
  const wanted = typeof text === 'string' ? text.trim().toLowerCase() : '';
  if (!wanted) return null;
  return (
    registry.consumers.find((c) => [c.id, c.team.toLowerCase(), c.project.toLowerCase()].includes(wanted)) ??
    registry.consumers.find((c) => c.team.toLowerCase().includes(wanted)) ??
    null
  );
}

// ---------------------------------------------------------------------------
// 1. who-consumes

/**
 * @param {Registry} registry
 * @param {{ operation?: unknown, api?: unknown }} input
 */
export function whoConsumes(registry, { operation, api }) {
  const { patterns, invalid } = parseOperationList(operation);
  if (patterns.length !== 1 || invalid.length > 0) {
    return { error: 'Give one operation, like "POST /refunds" (or a path like "/refunds" for every method).' };
  }
  const [pattern] = patterns;
  const apis = findApis(registry, api);
  if (apis.length === 0) return { error: noSuchApi(registry, api) };

  const consumers = teamsUsing(registry, apis, patterns);
  const apiNames = apis.map((a) => a.name).join(', ');
  return {
    operation: describePattern(pattern),
    apis: apis.map(apiFacts),
    consumers,
    summary:
      consumers.length === 0
        ? `No registered team uses ${describePattern(pattern)} of ${apiNames}.`
        : `${plural(consumers.length, 'team')} ${consumers.length === 1 ? 'uses' : 'use'} ${describePattern(pattern)} of ${apiNames}: ${consumers.map((c) => `${c.team} (${c.project})`).join(', ')}.`,
  };
}

// ---------------------------------------------------------------------------
// 2. impact-of-change

/**
 * @param {Registry} registry
 * @param {PrRecord[]} records
 * @param {{ operations?: unknown, api?: unknown }} input
 */
export function impactOfChange(registry, records, { operations, api }) {
  const { patterns, invalid } = parseOperationList(operations);
  if (patterns.length === 0) {
    return { error: 'Give the operations you plan to change, like "POST /refunds, GET /refunds/{refundId}".' };
  }
  const apis = findApis(registry, api);
  if (apis.length === 0) return { error: noSuchApi(registry, api) };

  const affectedTeams = teamsUsing(registry, apis, patterns);
  const repositories = new Set(apis.map((a) => a.repository));

  // Other open pull requests Blast Radius has checked that already change these operations.
  const openPullRequests = records
    .filter((record) => isOpen(record) && repositories.has(record.repositoryName))
    .map((record) => {
      const touched = uniqueStrings(
        record.teams.flatMap((team) => team.changes).filter((change) => patterns.some((p) => matchesPattern(p, change))).map(formatOperation),
      );
      return { record, touched };
    })
    .filter(({ touched }) => touched.length > 0)
    .slice(0, LIMITS.pullRequests)
    .map(({ record, touched }) => ({ ...pullRequestFacts(record), operationsTouched: touched, teams: teamStatuses(record) }));

  const changed = patterns.map(describePattern).join(', ');
  const teamsText =
    affectedTeams.length === 0
      ? 'no registered team uses them'
      : `${affectedTeams.map((t) => `${t.team} (${t.project})`).join(', ')} would be affected and would get a migration work item`;
  const prText =
    openPullRequests.length === 0
      ? ''
      : ` Already in progress: ${openPullRequests.map((pr) => `PR #${pr.id} "${pr.title}"`).join('; ')}.`;

  return {
    operations: patterns.map(describePattern),
    ...(invalid.length > 0 ? { notUnderstood: invalid } : {}),
    apis: apis.map(apiFacts),
    affectedTeams,
    openPullRequests,
    summary: `Changing ${changed} in ${apis.map((a) => a.name).join(', ')}: ${teamsText}.${prText}`,
  };
}

// ---------------------------------------------------------------------------
// 3. check-contract-change

/**
 * Run the same contract checker the Bitbucket merge check uses on two
 * versions of a spec, then find who is affected.
 * @param {Registry} registry
 * @param {{ beforeSpec?: unknown, afterSpec?: unknown, api?: unknown }} input
 */
export function checkContractChange(registry, { beforeSpec, afterSpec, api }) {
  if (typeof beforeSpec !== 'string' || !beforeSpec.trim() || typeof afterSpec !== 'string' || !afterSpec.trim()) {
    return { error: 'Give the full OpenAPI file before and after the change (beforeSpec and afterSpec).' };
  }
  const apis = findApis(registry, api);
  if (registry.apis.length > 0 && apis.length === 0) return { error: noSuchApi(registry, api) };
  if (apis.length > 1) {
    return { error: `Several APIs are registered (${apis.map((a) => a.id).join(', ')}). Say which one this spec belongs to (api).` };
  }
  const target = apis[0] ?? null;
  const contractFile = target?.contractFile ?? 'openapi.yaml';

  /** @type {[any, any]} */
  let specs;
  try {
    specs = [parseContract(beforeSpec, contractFile), parseContract(afterSpec, contractFile)];
  } catch (error) {
    if (error instanceof ContractParseError) return { error: `The spec could not be read: ${error.message}` };
    throw error;
  }

  /** @type {IncomingBreakingChange[]} */
  const breakingChanges = findBreakingChanges(specs[0], specs[1]).map((change) => ({ ...change, contractFile }));
  const impact = target ? findAffectedTeams(registry, target.repository, breakingChanges) : null;
  const affectedTeams = (impact?.affected ?? []).slice(0, LIMITS.teams).map(({ consumer, changes }) => ({
    ...teamFacts(consumer),
    changes: changes.map(changeFacts),
  }));

  let verdictPreview;
  if (breakingChanges.length === 0) verdictPreview = 'No breaking changes: the Blast Radius check will pass.';
  else if (!target) verdictPreview = 'This API is not registered in Blast Radius, so affected teams cannot be named. Ask a Jira admin to register it.';
  else if (affectedTeams.length === 0) verdictPreview = 'Breaking, but no registered team uses the changed operations: the check will pass.';
  else verdictPreview = `The pull request will be blocked until ${affectedTeams.map((t) => t.team).join(' and ')} acknowledge; each gets a migration work item in Jira.`;

  // What was compared. AI clients have to type the files into the tool call and
  // sometimes shorten them; listing the operations makes a shortened file easy
  // to spot (fewer operations than the real file has).
  const [operationsBefore, operationsAfter] = specs.map(listOperations);
  const compared = {
    operationsBefore: operationsBefore.length,
    operationsAfter: operationsAfter.length,
    operations: uniqueStrings([...operationsBefore, ...operationsAfter]).slice(0, LIMITS.changes),
    note: 'If the real files have more operations than listed here, the text was shortened: send the complete files unchanged.',
  };

  return {
    api: target ? apiFacts(target) : null,
    compared,
    totalBreakingChanges: breakingChanges.length,
    breakingChanges: breakingChanges.slice(0, LIMITS.changes).map(changeFacts),
    affectedTeams,
    verdictPreview,
    summary:
      (breakingChanges.length === 0
        ? 'No breaking changes found.'
        : `${plural(breakingChanges.length, 'breaking change')}. ${verdictPreview}`) +
      ` Compared ${plural(operationsBefore.length, 'operation')} before and ${operationsAfter.length} after.`,
  };
}

/**
 * Every operation in a parsed OpenAPI document, as "METHOD /path".
 * @param {Record<string, any>} spec
 * @returns {string[]}
 */
function listOperations(spec) {
  const paths = isObject(spec.paths) ? spec.paths : {};
  return Object.entries(paths).flatMap(([path, item]) =>
    isObject(item) ? HTTP_METHODS.filter((method) => isObject(item[method])).map((method) => `${method.toUpperCase()} ${path}`) : [],
  );
}

// ---------------------------------------------------------------------------
// 4. draft-migration-note

/**
 * The facts for a migration note to one team, plus a ready-made draft the
 * agent can polish. Uses the team's newest pull request (or the one asked for).
 * @param {Registry} registry
 * @param {PrRecord[]} records
 * @param {{ team?: unknown, pullRequestId?: unknown }} input
 */
export function draftMigrationNote(registry, records, { team, pullRequestId }) {
  const consumer = findTeam(registry, team);
  if (!consumer) return { error: noSuchTeam(registry, team) };
  const prId = toPullRequestId(pullRequestId);

  // Without a PR number, only open pull requests: a merged or declined one needs no note.
  const match = records
    .filter((record) => (prId === null ? isOpen(record) : record.pullRequestId === prId))
    .map((record) => ({ record, state: record.teams.find((t) => t.consumerId === consumer.id && t.active) }))
    .find((entry) => entry.state);
  if (!match || !match.state) {
    return {
      error: prId
        ? `Pull request #${prId} does not affect ${consumer.team}.`
        : `No pull request checked by Blast Radius currently affects ${consumer.team}.`,
    };
  }
  const { record, state } = match;
  const apiName = record.apiName || 'API';
  const changes = state.changes.slice(0, LIMITS.changes).map(changeFacts);
  const pr = pullRequestFacts(record);
  const acknowledged = isAcknowledged(state);
  const workItemText = state.issueKey ?? 'your migration work item';
  // Already acknowledged: say so (with the date) instead of asking for it again.
  const acknowledgeStep =
    acknowledged && state.acknowledgement
      ? `- ${consumer.team} acknowledged these changes on ${state.acknowledgement.at.slice(0, 10)} (in ${workItemText}); nothing else is needed from the team for this pull request.`
      : `- Then acknowledge in the Blast Radius panel on ${workItemText}; the pull request is blocked until every affected team has.`;

  const draft = [
    `Heads-up: ${apiName} change affects ${consumer.team}`,
    '',
    `${record.repositoryName} PR #${pr.id} ("${pr.title}") changes the ${apiName} in ways that break operations ${consumer.team} uses:`,
    ...changes.map((c) => `- ${c.operation}: ${c.detail}`),
    '',
    'What to do:',
    '- Update your integration for the changes above (for removed fields, stop reading them; for newly required fields, start sending them).',
    acknowledgeStep,
    '',
    // Sample pull requests (admin page, Try it tab) have no Bitbucket page.
    pr.url ? `Pull request: ${pr.url}` : `Pull request: ${record.repositoryName} PR #${pr.id} (a sample pull request from the Blast Radius Try it tab)`,
    ...(record.providerIssueKey ? [`Provider work item: ${record.providerIssueKey}`] : []),
  ].join('\n');

  return {
    team: teamFacts(consumer),
    pullRequest: pr,
    apiName,
    changes,
    workItem: state.issueKey,
    providerWorkItem: record.providerIssueKey,
    acknowledged,
    acknowledgedOn: acknowledged && state.acknowledgement ? state.acknowledgement.at : null,
    draft,
    summary: `Migration note for ${consumer.team} about PR #${pr.id} (${plural(changes.length, 'breaking change')}).`,
  };
}

// ---------------------------------------------------------------------------
// 5. pending-acknowledgements

/**
 * Open acknowledgements for a team, or for every team the asking user owns.
 * @param {Registry} registry
 * @param {PrRecord[]} records
 * @param {{ team?: unknown, accountId: string | null }} input  accountId comes from the Forge context.
 */
export function pendingAcknowledgements(registry, records, { team, accountId }) {
  /** @type {Consumer[]} */
  let teams;
  if (typeof team === 'string' && team.trim()) {
    const consumer = findTeam(registry, team);
    if (!consumer) return { error: noSuchTeam(registry, team) };
    teams = [consumer];
  } else {
    teams = registry.consumers.filter((c) => accountId !== null && c.owner === accountId);
    if (teams.length === 0) {
      return { teams: [], items: [], summary: 'You are not registered as the owner of any team in Blast Radius. Ask about a specific team instead.' };
    }
  }
  const ids = new Set(teams.map((t) => t.id));

  const items = records
    .flatMap((record) =>
      record.teams
        .filter((state) => isOpen(record) && ids.has(state.consumerId) && state.active && !isAcknowledged(state))
        .map((state) => ({
          team: state.team,
          workItem: state.issueKey,
          pullRequest: pullRequestFacts(record),
          apiName: record.apiName || 'API',
          breakingChanges: state.changes.length,
          lastChecked: record.updatedAt,
        })),
    )
    .slice(0, LIMITS.items);

  return {
    teams: teams.map(teamFacts),
    items,
    summary:
      items.length === 0
        ? `Nothing to acknowledge for ${teams.map((t) => t.team).join(', ')}.`
        : `${plural(items.length, 'acknowledgement')} waiting: ${items.map((i) => `${i.team} for PR #${i.pullRequest.id}${i.workItem ? ` (${i.workItem})` : ''}`).join('; ')}.`,
  };
}

// ---------------------------------------------------------------------------
// Acknowledging from Rovo

/** A Jira work item key, e.g. "LED-1". */
const WORK_ITEM_KEY = /^[A-Z][A-Z0-9_]{0,9}-[1-9][0-9]{0,8}$/;

/**
 * Read the work item key the person gave: "LED-1", "led-1", "`LED-1`",
 * "LED-1." or a work item link (".../browse/LED-1"). Null when it isn't one.
 * @param {unknown} value
 * @returns {string | null}
 */
export function parseWorkItemKey(value) {
  if (typeof value !== 'string') return null;
  const cleaned = value.trim().replace(/^["'`]+|["'`.,;:!?]+$/g, '').toUpperCase();
  const key = cleaned.match(/\/BROWSE\/([A-Z][A-Z0-9_]{0,9}-[1-9][0-9]{0,8})(?![0-9])/)?.[1] ?? cleaned;
  return WORK_ITEM_KEY.test(key) ? key : null;
}

/**
 * Which PR (and team) a work item belongs to. Records are newest first, so a
 * key is matched to the most recently checked PR.
 * @param {PrRecord[]} records
 * @param {string} key
 * @returns {{ record: PrRecord, team: TeamState } | { record: PrRecord, team: null } | null}
 *          team null = it is the provider work item.
 */
export function findWorkItem(records, key) {
  for (const record of records) {
    const team = record.teams.find((candidate) => candidate.issueKey === key);
    if (team) return { record, team };
    if (record.providerIssueKey === key) return { record, team: null };
  }
  return null;
}

/**
 * Explain that the provider work item can't be acknowledged, and where to go instead.
 * @param {PrRecord} record
 * @param {string} key
 */
export function providerWorkItemError(record, key) {
  const items = record.teams.filter((team) => team.active && team.issueKey).map((team) => `${team.team} (${team.issueKey})`);
  return `${key} is the provider work item for PR #${record.pullRequestId}. Each affected team acknowledges on its own migration work item${items.length > 0 ? `: ${items.join(', ')}` : ''}.`;
}

/**
 * The answer after an acknowledgement (or when it had already been made).
 * @param {PrRecord} record     The record as saved after acknowledging.
 * @param {string} consumerId
 * @param {string} key          The migration work item, e.g. "LED-1".
 * @param {boolean} acknowledgedNow
 */
export function acknowledgementAnswer(record, consumerId, key, acknowledgedNow) {
  const state = record.teams.find((team) => team.consumerId === consumerId);
  const teams = teamStatuses(record);
  const waiting = teams.filter((team) => !team.acknowledged);
  const name = state?.team ?? consumerId;
  const pr = `${record.repositoryName} PR #${record.pullRequestId}`;

  const first = acknowledgedNow
    ? `Done: ${name} acknowledged the ${record.apiName || 'API'} changes in ${pr} (${key}).`
    : `${name} had already acknowledged these changes${state?.acknowledgement ? ` on ${state.acknowledgement.at.slice(0, 10)}` : ''}, so nothing was changed.`;
  const next = !isOpen(record)
    ? `The pull request was already ${record.state}, so this only records that ${name} has seen the changes.`
    : waiting.length > 0
      ? `Still waiting for ${waiting.map((team) => (team.workItem ? `${team.team} (${team.workItem})` : team.team)).join(', ')}.`
      : isSampleRecord(record)
        ? 'Every affected team has acknowledged. Click Refresh on the Try it tab (Jira settings → Apps → Blast Radius) and the sample pull request is ready to merge.'
        : 'Every affected team has acknowledged, so the Blast Radius check on the pull request passes on its next run (a push, or Rerun in Bitbucket).';

  return {
    acknowledged: true,
    acknowledgedNow,
    team: name,
    workItem: key,
    pullRequest: pullRequestFacts(record),
    teams,
    allAcknowledged: waiting.length === 0,
    summary: `${first} ${next}`,
  };
}

// ---------------------------------------------------------------------------
// Shared helpers

/**
 * Teams that use any of the patterns in any of the APIs, with the matching operations.
 * @param {Registry} registry
 * @param {Api[]} apis
 * @param {OperationPattern[]} patterns
 */
function teamsUsing(registry, apis, patterns) {
  const apiIds = new Set(apis.map((a) => a.id));
  return registry.consumers
    .map((consumer) => {
      const operations = consumer.uses
        .filter((use) => apiIds.has(use.api))
        .flatMap((use) => use.operations)
        .filter((text) => {
          const operation = parseOperation(text);
          return operation !== null && patterns.some((p) => matchesPattern(p, operation));
        });
      return { consumer, operations: uniqueStrings(operations) };
    })
    .filter(({ operations }) => operations.length > 0)
    .sort((a, b) => a.consumer.team.localeCompare(b.consumer.team))
    .slice(0, LIMITS.teams)
    .map(({ consumer, operations }) => ({ ...teamFacts(consumer), operations }));
}

/** @param {Api} api */
function apiFacts(api) {
  return { id: api.id, name: api.name, repository: api.repository, contractFile: api.contractFile, providerSpace: api.providerProject };
}

/**
 * A team as shown in answers. The owner's account id is deliberately left out:
 * answers can be shown in chats and coding tools, and nobody needs the raw id.
 * @param {Consumer} consumer
 */
function teamFacts(consumer) {
  return { team: consumer.team, project: consumer.project };
}

/** @param {IncomingBreakingChange} change */
function changeFacts(change) {
  return { operation: formatOperation(change), kind: change.kind, detail: change.detail };
}

/** @param {PrRecord} record */
function pullRequestFacts(record) {
  return {
    id: record.pullRequestId,
    title: record.title,
    repository: record.repositoryName,
    url: pullRequestUrl(record),
    checkResult: buildVerdict(record).verdict,
    state: record.state ?? 'open',
    lastChecked: record.updatedAt,
  };
}

/** @param {PrRecord} record */
function teamStatuses(record) {
  return record.teams
    .filter((team) => team.active)
    .map((team) => ({ team: team.team, workItem: team.issueKey, acknowledged: isAcknowledged(team) }));
}

/** @param {unknown} value */
function toPullRequestId(value) {
  const number = typeof value === 'string' ? Number(value.replace(/^#/, '')) : value;
  return Number.isSafeInteger(number) && /** @type {number} */ (number) > 0 ? /** @type {number} */ (number) : null;
}

/** @param {Registry} registry @param {unknown} text */
function noSuchApi(registry, text) {
  const known = registry.apis.map((a) => `${a.name} (${a.id})`).join(', ');
  return known ? `No registered API matches "${String(text)}". Registered APIs: ${known}.` : 'No APIs are registered in Blast Radius yet.';
}

/** @param {Registry} registry @param {unknown} text */
function noSuchTeam(registry, text) {
  const known = registry.consumers.map((c) => c.team).join(', ');
  if (!text) return 'Say which team you mean.';
  return known ? `No registered team matches "${String(text)}". Registered teams: ${known}.` : 'No teams are registered in Blast Radius yet.';
}

/** @param {string[]} values */
function uniqueStrings(values) {
  return [...new Set(values)];
}

/** @param {number} count @param {string} noun */
function plural(count, noun) {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}
