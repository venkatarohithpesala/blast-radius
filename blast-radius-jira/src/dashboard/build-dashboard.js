// @ts-check
/**
 * The Blast Radius dashboard (Jira → Apps → Blast Radius): everything the page
 * shows, computed from the registry, the stored PR records and the reminder
 * counts. Pure function, no Forge, no Jira calls; fully unit tested.
 *
 *   totals        → the tiles at the top
 *   pullRequests  → "Pull requests" tab: every checked PR, blocked ones first
 *   waiting       → "Waiting on teams" tab: who is holding up which PR, for how long
 *   apis          → "Dependency map" tab: per API, which teams use which operations
 *   activity      → "Activity" tab: what happened recently, newest first
 *
 * The Bitbucket app tells Blast Radius when a pull request is merged or
 * declined; closed PRs stay listed but no longer count as blocking. A PR that
 * is still open but has had no activity for 14 days counts as "inactive"
 * (probably abandoned), the same rule the reminders use.
 */
import { buildVerdict } from '../domain/verdict.js';
import { isAcknowledged, isOpen } from '../domain/pr-record.js';
import { operationKey, parseOperation, formatOperation } from '../domain/operations.js';
import { pullRequestUrl } from '../work-items/content.js';
import { REMINDER_RULES } from '../reminders/reminders.js';
import { reminderKey } from '../storage/stores.js';

/** Caps that keep the page fast and its data small. */
export const DASHBOARD_LIMITS = Object.freeze({ pullRequests: 100, waiting: 100, activity: 50, operations: 200 });

const DAY = 24 * 60 * 60 * 1000;
/** "Breaking changes caught" counts PRs checked within this many days. */
export const CAUGHT_WINDOW_DAYS = 30;

/** @typedef {import('../domain/registry.js').Registry} Registry */
/** @typedef {import('../domain/pr-record.js').PrRecord} PrRecord */
/** @typedef {import('../domain/pr-record.js').TeamState} TeamState */
/** @typedef {import('../storage/stores.js').ReminderState} ReminderState */

/**
 * @typedef {'blocked' | 'ready' | 'no_impact' | 'merged' | 'declined' | 'inactive'} PullRequestStatus
 *   blocked   – an affected team still has to acknowledge (or the change was too big to check)
 *   ready     – every affected team acknowledged
 *   no_impact – breaking changes, but no registered team uses those operations
 *   merged    – merged (see mergedBeforeAcknowledgement)
 *   declined  – declined: the changes will not ship
 *   inactive  – still open, but no activity for 14 days (probably abandoned)
 */

/**
 * @typedef {Object} DashboardTeam
 * @property {string} team
 * @property {string | null} workItem
 * @property {boolean} acknowledged
 * @property {'panel' | 'rovo' | null} via   How the team acknowledged (null = not yet).
 */

/**
 * @typedef {Object} PullRequestRow
 * @property {string} key               Unique per PR (for table rows).
 * @property {number} id
 * @property {string} title
 * @property {string} repository
 * @property {string} url
 * @property {string} apiName
 * @property {number} breakingChanges
 * @property {PullRequestStatus} status
 * @property {DashboardTeam[]} teams    Teams currently affected.
 * @property {string | null} providerWorkItem
 * @property {string} lastActivity      ISO time.
 * @property {string | null} closedAt   When it was merged or declined.
 * @property {string[]} mergedBeforeAcknowledgement  Teams that had not acknowledged when it was merged.
 */

/**
 * @typedef {Object} WaitingRow
 * @property {string} key
 * @property {string} team
 * @property {string} owner             Account id, shown as the person's name and avatar.
 * @property {string | null} workItem
 * @property {{ id: number, title: string, repository: string, url: string }} pullRequest
 * @property {string} apiName
 * @property {number} breakingChanges   This team's changes.
 * @property {string} waitingSince      ISO time.
 * @property {number} waitingDays       Whole days (0 on the first day).
 * @property {number} remindersSent     For the current changes.
 * @property {number} remindersMax
 */

/**
 * @typedef {Object} OperationUse
 * @property {string} operation         "GET /refunds/{refundId}"
 * @property {string[]} teams           Teams that use it, A–Z.
 * @property {OpenChange[]} openPullRequests Active PRs that break it, by PR number.
 */

/**
 * @typedef {Object} OpenChange
 * @property {number} id          PR number.
 * @property {boolean} waiting    A team using this operation still has to acknowledge
 *                                (false = everyone affected by it acknowledged).
 */

/**
 * @typedef {Object} ApiMap
 * @property {string} id
 * @property {string} name
 * @property {string} repository
 * @property {string} providerProject
 * @property {string[]} teams           Every team that uses this API, A–Z.
 * @property {OperationUse[]} operations Most-used first.
 * @property {boolean} truncated        More operations than shown.
 */

/**
 * @typedef {Object} ActivityRow
 * @property {string} key
 * @property {string} at
 * @property {string} event
 * @property {string} detail
 * @property {{ id: number, repository: string, url: string }} pullRequest
 */

/**
 * @typedef {Object} Dashboard
 * @property {string} generatedAt
 * @property {{ blockedPullRequests: number, waitingAcknowledgements: number, breakingChangesCaught: number, mergedBeforeAcknowledgement: number, teams: number, apis: number }} totals
 * @property {PullRequestRow[]} pullRequests
 * @property {WaitingRow[]} waiting
 * @property {ApiMap[]} apis
 * @property {ActivityRow[]} activity
 * @property {{ pullRequests: boolean, activity: boolean }} truncated
 */

/**
 * @param {Object} input
 * @param {Registry} input.registry
 * @param {PrRecord[]} input.records                  Newest first (stores.listRecords).
 * @param {Map<string, ReminderState>} [input.reminders]  By storage key (stores.listReminders).
 * @param {Date} input.now
 * @returns {Dashboard}
 */
export function buildDashboard({ registry, records, reminders = new Map(), now }) {
  const nowMs = now.getTime();
  /** Open and not abandoned: counts as blocking, waiting, and in the dependency map. */
  const isActive = (/** @type {PrRecord} */ record) =>
    isOpen(record) && nowMs - Date.parse(record.updatedAt) < REMINDER_RULES.quietDaysToStop * DAY;

  const rows = records.map((record) => pullRequestRow(record, isActive(record)));
  const statusOrder = { blocked: 0, ready: 1, no_impact: 2, merged: 3, declined: 4, inactive: 5 };
  const pullRequests = [...rows].sort(
    (a, b) => statusOrder[a.status] - statusOrder[b.status] || b.lastActivity.localeCompare(a.lastActivity),
  );

  const waiting = records
    .filter(isActive)
    .flatMap((record) =>
      record.teams
        .filter((team) => team.active && !isAcknowledged(team))
        .map((team) => waitingRow(record, team, reminders, nowMs)),
    )
    .sort((a, b) => a.waitingSince.localeCompare(b.waitingSince));

  const activity = records
    .flatMap((record) =>
      collapseRepeatedChecks(record.history).map(({ entry, index }) => ({
        key: `${record.repository}:${record.pullRequestId}:${index}`,
        at: entry.at,
        event: entry.event,
        detail: entry.detail,
        pullRequest: { id: record.pullRequestId, repository: record.repositoryName, url: pullRequestUrl(record) },
      })),
    )
    .concat(reminderActivity(records, reminders))
    .sort((a, b) => b.at.localeCompare(a.at));

  const caughtSince = nowMs - CAUGHT_WINDOW_DAYS * DAY;
  return {
    generatedAt: now.toISOString(),
    totals: {
      blockedPullRequests: rows.filter((row) => row.status === 'blocked').length,
      waitingAcknowledgements: waiting.length,
      breakingChangesCaught: records
        .filter((record) => Date.parse(record.updatedAt) >= caughtSince)
        .reduce((sum, record) => sum + record.totalBreakingChanges, 0),
      mergedBeforeAcknowledgement: rows.filter((row) => row.mergedBeforeAcknowledgement.length > 0).length,
      teams: registry.consumers.length,
      apis: registry.apis.length,
    },
    pullRequests: pullRequests.slice(0, DASHBOARD_LIMITS.pullRequests),
    waiting: waiting.slice(0, DASHBOARD_LIMITS.waiting),
    apis: registry.apis.map((api) => apiMap(api, registry, records.filter(isActive))),
    activity: activity.slice(0, DASHBOARD_LIMITS.activity),
    truncated: {
      pullRequests: pullRequests.length > DASHBOARD_LIMITS.pullRequests,
      activity: activity.length > DASHBOARD_LIMITS.activity,
    },
  };
}

/**
 * @param {PrRecord} record
 * @param {boolean} active
 * @returns {PullRequestRow}
 */
function pullRequestRow(record, active) {
  const teams = record.teams
    .filter((team) => team.active)
    .map((team) => {
      const acknowledged = isAcknowledged(team);
      return {
        team: team.team,
        workItem: team.issueKey,
        acknowledged,
        via: acknowledged ? team.acknowledgement?.via ?? 'panel' : null,
      };
    });
  /** @type {PullRequestStatus} */
  let status;
  if (record.state === 'merged' || record.state === 'declined') status = record.state;
  else if (!active) status = 'inactive';
  else if (buildVerdict(record).verdict === 'blocked') status = 'blocked';
  else status = teams.length > 0 ? 'ready' : 'no_impact';

  return {
    key: `${record.repository}:${record.pullRequestId}`,
    id: record.pullRequestId,
    title: record.title,
    repository: record.repositoryName,
    url: pullRequestUrl(record),
    apiName: record.apiName || 'API',
    breakingChanges: record.totalBreakingChanges,
    status,
    teams,
    providerWorkItem: record.providerIssueKey ?? null,
    lastActivity: record.updatedAt,
    closedAt: record.closedAt ?? null,
    mergedBeforeAcknowledgement: record.state === 'merged' ? record.closedWithoutAcknowledgement ?? [] : [],
  };
}

/**
 * @param {PrRecord} record
 * @param {TeamState} team
 * @param {Map<string, ReminderState>} reminders
 * @param {number} nowMs
 * @returns {WaitingRow}
 */
function waitingRow(record, team, reminders, nowMs) {
  const waitingSince = team.pendingSince ?? record.createdAt;
  const state = reminders.get(reminderKey(record.repository, record.pullRequestId, team.consumerId));
  return {
    key: `${record.repository}:${record.pullRequestId}:${team.consumerId}`,
    team: team.team,
    owner: team.owner,
    workItem: team.issueKey,
    pullRequest: { id: record.pullRequestId, title: record.title, repository: record.repositoryName, url: pullRequestUrl(record) },
    apiName: record.apiName || 'API',
    breakingChanges: team.changes.length,
    waitingSince,
    waitingDays: Math.max(0, Math.floor((nowMs - Date.parse(waitingSince)) / DAY)),
    // Reminders about an older set of changes don't count for the current one.
    remindersSent: state && state.fingerprint === team.fingerprint ? state.sent : 0,
    remindersMax: REMINDER_RULES.maxPerChangeSet,
  };
}

/**
 * A Rerun (or a push that changes nothing) adds the same "checked" entry again.
 * Show identical checks in a row once, e.g. "… (checked 3 times)", at the latest time.
 * @param {import('../domain/pr-record.js').HistoryEntry[]} history  Oldest first.
 * @returns {Array<{ entry: import('../domain/pr-record.js').HistoryEntry, index: number }>}
 */
function collapseRepeatedChecks(history) {
  /** @type {Array<{ entry: import('../domain/pr-record.js').HistoryEntry, index: number, count: number }>} */
  const kept = [];
  history.forEach((entry, index) => {
    const last = kept.at(-1);
    if (last && entry.event === 'pr_checked' && last.entry.event === 'pr_checked' && last.entry.detail === entry.detail) {
      last.count += 1;
      last.entry = { ...last.entry, at: entry.at };
      return;
    }
    kept.push({ entry, index, count: 1 });
  });
  return kept.map(({ entry, index, count }) => ({
    entry: count > 1 ? { ...entry, detail: `${entry.detail} (checked ${count} times)` } : entry,
    index,
  }));
}

/**
 * The last reminder sent to each team, as activity entries.
 * (Only the latest is stored; earlier ones are in the work item's comments.)
 * @param {PrRecord[]} records
 * @param {Map<string, ReminderState>} reminders
 * @returns {ActivityRow[]}
 */
function reminderActivity(records, reminders) {
  return records.flatMap((record) =>
    record.teams.flatMap((team) => {
      const state = reminders.get(reminderKey(record.repository, record.pullRequestId, team.consumerId));
      if (!state) return [];
      return [
        {
          key: `${record.repository}:${record.pullRequestId}:reminder:${team.consumerId}`,
          at: state.lastAt,
          event: 'reminder_sent',
          detail: `Reminder ${state.sent} of ${REMINDER_RULES.maxPerChangeSet} sent to ${team.team}${team.issueKey ? ` on ${team.issueKey}` : ''}`,
          pullRequest: { id: record.pullRequestId, repository: record.repositoryName, url: pullRequestUrl(record) },
        },
      ];
    }),
  );
}

/**
 * Who uses which operation of one API, and which active PRs break it.
 * @param {import('../domain/registry.js').Api} api
 * @param {Registry} registry
 * @param {PrRecord[]} activeRecords
 * @returns {ApiMap}
 */
function apiMap(api, registry, activeRecords) {
  /** @type {Map<string, { operation: string, teams: Set<string>, openPullRequests: Map<number, boolean> }>} */
  const byKey = new Map();
  /** @type {Set<string>} */
  const teams = new Set();

  for (const consumer of registry.consumers) {
    for (const use of consumer.uses.filter((u) => u.api === api.id)) {
      for (const text of use.operations) {
        const operation = parseOperation(text);
        if (!operation) continue;
        const key = operationKey(operation);
        const entry = byKey.get(key) ?? { operation: formatOperation(operation), teams: new Set(), openPullRequests: new Map() };
        entry.teams.add(consumer.team);
        teams.add(consumer.team);
        byKey.set(key, entry);
      }
    }
  }

  // Mark operations that an active PR of this API breaks, and whether a team
  // affected through that operation is still waiting to acknowledge.
  for (const record of activeRecords.filter((r) => r.repositoryName === api.repository)) {
    for (const team of record.teams.filter((t) => t.active)) {
      const waiting = !isAcknowledged(team);
      for (const change of team.changes) {
        const prs = byKey.get(operationKey(change))?.openPullRequests;
        if (prs) prs.set(record.pullRequestId, (prs.get(record.pullRequestId) ?? false) || waiting);
      }
    }
  }

  const operations = [...byKey.values()]
    .map((entry) => ({
      operation: entry.operation,
      teams: [...entry.teams].sort((a, b) => a.localeCompare(b)),
      openPullRequests: [...entry.openPullRequests]
        .map(([id, waiting]) => ({ id, waiting }))
        .sort((a, b) => a.id - b.id),
    }))
    .sort((a, b) => b.teams.length - a.teams.length || a.operation.localeCompare(b.operation));

  return {
    id: api.id,
    name: api.name,
    repository: api.repository,
    providerProject: api.providerProject,
    teams: [...teams].sort((a, b) => a.localeCompare(b)),
    operations: operations.slice(0, DASHBOARD_LIMITS.operations),
    truncated: operations.length > DASHBOARD_LIMITS.operations,
  };
}
