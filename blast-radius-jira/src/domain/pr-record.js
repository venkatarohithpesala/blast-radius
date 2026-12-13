// @ts-check
/**
 * The PR record: everything Blast Radius remembers about one pull request.
 *
 *   - which teams are affected and by which changes,
 *   - the migration work item created for each team,
 *   - who acknowledged, when, and for which exact set of changes,
 *   - a history of events (the audit trail shown on the provider work item).
 *
 * A PR is checked again on every push. `reconcileRecord` merges the new result
 * into the stored record so that work items are never duplicated and
 * acknowledgements survive pushes that don't change what a team is affected by.
 *
 * Pure functions (no storage, no Jira calls); fully unit tested.
 */
import crypto from 'node:crypto';
import { operationKey } from './operations.js';

/** Keep the history bounded; the oldest entries are dropped first. */
export const MAX_HISTORY = 50;

/** @typedef {import('./payload.js').IngestPayload} IngestPayload */
/** @typedef {import('./payload.js').IncomingBreakingChange} IncomingBreakingChange */
/** @typedef {import('./impact.js').ImpactResult} ImpactResult */

/**
 * @typedef {Object} Acknowledgement
 * @property {string} accountId    Who clicked Acknowledge.
 * @property {string} at           ISO time.
 * @property {string} fingerprint  The team's changes at that moment.
 * @property {AcknowledgedVia} [via]  Where it was done (missing on acknowledgements before 8 Dec 2026: the panel).
 */

/**
 * Where an acknowledgement was made: the Acknowledge button in the work item
 * panel, or by asking the Blast Radius agent in Rovo chat.
 * @typedef {'panel' | 'rovo'} AcknowledgedVia
 */

/**
 * @typedef {Object} TeamState
 * @property {string} consumerId
 * @property {string} team
 * @property {string} project       Jira space key for the migration work item.
 * @property {string} owner         Jira account ID allowed to acknowledge.
 * @property {IncomingBreakingChange[]} changes
 * @property {string} fingerprint   Hash of `changes`; if it changes, the acknowledgement must be renewed.
 * @property {boolean} active       false once the PR no longer affects this team.
 * @property {string | null} issueKey
 * @property {string | null} [issueId]   Permanent Jira id of the work item (records before 5 Dec lack it).
 * @property {Acknowledgement | null} acknowledgement
 * @property {string | null} [pendingSince]  When the team started waiting to acknowledge its
 *                                           current changes (ISO). Used for reminders.
 *                                           Records before 8 Dec 2026 lack it.
 */

/**
 * @typedef {{ at: string, event: string, detail: string }} HistoryEntry
 */

/**
 * @typedef {Object} PrRecord
 * @property {string} repository        Repository UUID.
 * @property {string} repositoryName
 * @property {number} pullRequestId
 * @property {string} title
 * @property {string} sourceBranch
 * @property {string} sourceCommit
 * @property {string | null} [apiName]         From the registry's API entry, e.g. "Payments API".
 *                                             Optional: records saved before 5 Dec don't have it.
 * @property {string | null} providerProject   From the registry's API entry.
 * @property {string | null} providerIssueKey
 * @property {string | null} [providerIssueId]
 * @property {number} totalBreakingChanges
 * @property {boolean} truncated               More changes than were sent.
 * @property {string[]} unregisteredFiles
 * @property {TeamState[]} teams
 * @property {HistoryEntry[]} history
 * @property {string} createdAt
 * @property {string} updatedAt
 * @property {PullRequestState} [state]       Missing on records saved before 9 Dec 2026: open.
 * @property {string | null} [closedAt]       When it was merged or declined (ISO).
 * @property {string[]} [closedWithoutAcknowledgement]
 *           Teams that had not acknowledged when the PR was merged (empty when declined).
 */

/**
 * Whether the pull request is still open. Bitbucket tells us when it is
 * merged or declined (blast-radius-bitbucket: pull-request-closed.js).
 * @typedef {'open' | 'merged' | 'declined'} PullRequestState
 */

/**
 * Storage key for a PR's record. Forge storage keys allow only letters,
 * digits and a few symbols, so the braces of the UUID are dropped.
 * @param {string} repositoryUuid  "{e6c5...}"
 * @param {number} pullRequestId
 */
export function recordKey(repositoryUuid, pullRequestId) {
  return `pr:${repositoryUuid.replace(/[{}]/g, '')}:${pullRequestId}`;
}

/**
 * A short, stable hash of a team's changes. Order doesn't matter.
 *
 * It uses each change's `subject` (what changed, e.g. "response:200|reason"),
 * not its sentence, so improving a message's wording never makes a team
 * acknowledge again. Changes from older Bitbucket app versions have no
 * subject; for those the sentence is used, exactly as before.
 * @param {IncomingBreakingChange[]} changes
 */
export function fingerprintChanges(changes) {
  const lines = changes.map((c) => `${c.contractFile}|${operationKey(c)}|${c.kind}|${c.subject ?? c.detail}`).sort();
  return crypto.createHash('sha256').update(lines.join('\n')).digest('hex').slice(0, 16);
}

/**
 * The same changes as far as we can tell without subjects: same files,
 * operations and kinds of change.
 * @param {IncomingBreakingChange[]} changes
 */
function outlineOf(changes) {
  return changes
    .map((c) => `${c.contractFile}|${operationKey(c)}|${c.kind}`)
    .sort()
    .join('\n');
}

/**
 * One-time upgrade: the team acknowledged changes stored without subjects
 * (before 8 Dec 2026), and the same check now arrives with subjects. If the
 * files, operations and kinds are the same, it is the same change set with a
 * new fingerprint formula, so the acknowledgement is kept.
 * @param {TeamState} previous
 * @param {Acknowledgement} acknowledgement
 * @param {IncomingBreakingChange[]} changes
 */
function isSubjectUpgrade(previous, acknowledgement, changes) {
  return (
    acknowledgement.fingerprint === previous.fingerprint &&
    previous.changes.every((c) => c.subject === undefined) &&
    changes.every((c) => typeof c.subject === 'string') &&
    outlineOf(previous.changes) === outlineOf(changes)
  );
}

/**
 * Is the pull request still open? (Records saved before 9 Dec have no state: open.)
 * @param {PrRecord} record
 */
export function isOpen(record) {
  return (record.state ?? 'open') === 'open';
}

/**
 * Has this team acknowledged its CURRENT set of changes?
 * @param {TeamState} team
 */
export function isAcknowledged(team) {
  return team.acknowledgement !== null && team.acknowledgement.fingerprint === team.fingerprint;
}

/**
 * Merge a new check result into the stored record (or start a new record).
 *
 * @param {PrRecord | null} existing
 * @param {IngestPayload} payload
 * @param {ImpactResult} impact
 * @param {Date} now
 * @returns {PrRecord}
 */
export function reconcileRecord(existing, payload, impact, now) {
  const at = now.toISOString();
  /** @type {HistoryEntry[]} */
  const events = [];
  const previousTeams = new Map((existing?.teams ?? []).map((team) => [team.consumerId, team]));

  /** @type {TeamState[]} */
  const teams = impact.affected.map(({ consumer, changes }) => {
    const fingerprint = fingerprintChanges(changes);
    const previous = previousTeams.get(consumer.id);
    previousTeams.delete(consumer.id);

    let acknowledgement = previous?.acknowledgement ?? null;
    // The wait starts when a team is (newly) affected, or when its
    // acknowledgement no longer covers its changes. Otherwise it carries on.
    let pendingSince = previous?.pendingSince ?? null;
    if (!previous || !previous.active) {
      events.push({ at, event: 'team_affected', detail: `${consumer.team} is affected by ${plural(changes.length, 'change')}` });
      pendingSince = at;
    } else if (acknowledgement && acknowledgement.fingerprint !== fingerprint) {
      if (isSubjectUpgrade(previous, acknowledgement, changes)) {
        acknowledgement = { ...acknowledgement, fingerprint };
      } else {
        // The team agreed to a different set of changes; they must look again.
        acknowledgement = null;
        events.push({ at, event: 'acknowledgement_reset', detail: `${consumer.team}'s changes were updated; acknowledgement needed again` });
        pendingSince = at;
      }
    }

    return {
      consumerId: consumer.id,
      team: consumer.team,
      project: consumer.project,
      owner: consumer.owner,
      changes,
      fingerprint,
      active: true,
      issueKey: previous?.issueKey ?? null,
      issueId: previous?.issueId ?? null,
      acknowledgement,
      pendingSince,
    };
  });

  // Teams that were affected before but not any more stay in the record
  // (their work item exists), marked inactive so they no longer block.
  for (const previous of previousTeams.values()) {
    if (previous.active) {
      events.push({ at, event: 'team_no_longer_affected', detail: `${previous.team} is no longer affected` });
    }
    teams.push({ ...previous, active: false });
  }

  events.unshift({
    at,
    event: 'pr_checked',
    detail: `Commit ${payload.sourceCommit.slice(0, 7)}: ${plural(payload.totalBreakingChanges, 'breaking change')}, ${plural(impact.affected.length, 'team')} affected`,
  });

  return {
    repository: payload.repository,
    repositoryName: payload.repositoryName,
    pullRequestId: payload.pullRequestId,
    title: payload.pullRequestTitle,
    sourceBranch: payload.sourceBranch,
    sourceCommit: payload.sourceCommit,
    apiName: impact.apis[0]?.name ?? existing?.apiName ?? null,
    providerProject: impact.apis[0]?.providerProject ?? existing?.providerProject ?? null,
    providerIssueKey: existing?.providerIssueKey ?? null,
    providerIssueId: existing?.providerIssueId ?? null,
    totalBreakingChanges: payload.totalBreakingChanges,
    truncated: payload.totalBreakingChanges > payload.breakingChanges.length,
    unregisteredFiles: impact.unregisteredFiles,
    teams,
    history: [...(existing?.history ?? []), ...events].slice(-MAX_HISTORY),
    createdAt: existing?.createdAt ?? at,
    updatedAt: at,
    // Bitbucket only checks open pull requests, so a check means it is open
    // (for example a declined PR that was reopened).
    state: 'open',
    closedAt: null,
    closedWithoutAcknowledgement: [],
  };
}

/**
 * Record that the pull request was merged or declined.
 *
 * Merged while some affected team had not acknowledged (possible when the
 * merge check is only "recommended", e.g. on Bitbucket's Free plan): those
 * teams are remembered, so Blast Radius can warn them and show it.
 *
 * @param {PrRecord} record
 * @param {'merged' | 'declined'} state
 * @param {Date} closedAt   When Bitbucket says it happened.
 * @param {Date} now
 * @returns {{ record: PrRecord, changed: boolean, unacknowledged: TeamState[] }}
 *          changed false: it was already recorded (the same event delivered twice).
 */
export function markClosed(record, state, closedAt, now) {
  if (record.state === state) return { record, changed: false, unacknowledged: [] };

  const unacknowledged = state === 'merged' ? record.teams.filter((team) => team.active && !isAcknowledged(team)) : [];
  const names = unacknowledged.map((team) => team.team);
  const detail =
    state === 'declined'
      ? 'Pull request declined: these breaking changes will not ship'
      : names.length > 0
        ? `Pull request merged before ${joinNames(names)} acknowledged`
        : 'Pull request merged; every affected team had acknowledged';
  const at = now.toISOString();
  return {
    record: {
      ...record,
      state,
      closedAt: closedAt.toISOString(),
      closedWithoutAcknowledgement: names,
      history: [...record.history, { at: closedAt.toISOString(), event: state === 'merged' ? 'pr_merged' : 'pr_declined', detail }].slice(
        -MAX_HISTORY,
      ),
      updatedAt: at,
    },
    changed: true,
    unacknowledged,
  };
}

/**
 * Record an owner's acknowledgement.
 *
 * @param {PrRecord} record
 * @param {string} consumerId
 * @param {string} accountId   The user acknowledging (from the Forge context).
 * @param {Date} now
 * @param {AcknowledgedVia} [via]
 * @returns {{ record: PrRecord, error: null } | { record: null, error: 'unknown_team' | 'not_active' | 'not_owner' | 'already_acknowledged' }}
 */
export function acknowledge(record, consumerId, accountId, now, via = 'panel') {
  const team = record.teams.find((candidate) => candidate.consumerId === consumerId);
  if (!team) return { record: null, error: 'unknown_team' };
  if (!team.active) return { record: null, error: 'not_active' };
  if (team.owner !== accountId) return { record: null, error: 'not_owner' };
  if (isAcknowledged(team)) return { record: null, error: 'already_acknowledged' };

  const at = now.toISOString();
  return {
    record: {
      ...record,
      teams: record.teams.map((candidate) =>
        candidate === team ? { ...team, acknowledgement: { accountId, at, fingerprint: team.fingerprint, via } } : candidate,
      ),
      history: [
        ...record.history,
        { at, event: 'acknowledged', detail: `${team.team} acknowledged${via === 'rovo' ? ' in Rovo' : ''}` },
      ].slice(-MAX_HISTORY),
      updatedAt: at,
    },
    error: null,
  };
}

/**
 * Store a created work item key on the record.
 *
 * @param {PrRecord} record
 * @param {string | null} consumerId  null for the provider work item.
 * @param {string} issueKey
 * @param {Date} now
 * @param {string | null} [issueId]
 * @returns {PrRecord}
 */
export function withIssueKey(record, consumerId, issueKey, now, issueId = null) {
  const at = now.toISOString();
  if (consumerId === null) {
    return {
      ...record,
      providerIssueKey: issueKey,
      providerIssueId: issueId,
      history: [...record.history, { at, event: 'provider_issue_linked', detail: `Provider work item ${issueKey}` }].slice(-MAX_HISTORY),
      updatedAt: at,
    };
  }
  const team = record.teams.find((candidate) => candidate.consumerId === consumerId);
  return {
    ...record,
    teams: record.teams.map((candidate) => (candidate.consumerId === consumerId ? { ...candidate, issueKey, issueId } : candidate)),
    history: [
      ...record.history,
      { at, event: 'migration_issue_created', detail: `${team?.team ?? consumerId}: migration work item ${issueKey}` },
    ].slice(-MAX_HISTORY),
    updatedAt: at,
  };
}

/**
 * Save work item keys found or created during a check onto the LATEST stored
 * record. Keys already on the record win (another check got there first), so
 * a key is never overwritten and nothing else on the record is touched.
 *
 * An id is also filled in for a key the record already has without one
 * (work items created before ids were stored).
 *
 * @param {PrRecord} record    Freshly re-read from storage.
 * @param {Array<{ consumerId: string | null, issueKey: string, issueId?: string | null }>} keys
 * @param {Date} now
 * @returns {PrRecord}
 */
export function applyIssueKeys(record, keys, now) {
  let result = record;
  for (const { consumerId, issueKey, issueId = null } of keys) {
    if (consumerId === null) {
      if (!result.providerIssueKey) {
        result = withIssueKey(result, null, issueKey, now, issueId);
      } else if (!result.providerIssueId && issueId && result.providerIssueKey === issueKey) {
        result = { ...result, providerIssueId: issueId };
      }
      continue;
    }
    const team = result.teams.find((candidate) => candidate.consumerId === consumerId);
    if (!team) continue;
    if (!team.issueKey) {
      result = withIssueKey(result, consumerId, issueKey, now, issueId);
    } else if (!team.issueId && issueId && team.issueKey === issueKey) {
      result = {
        ...result,
        teams: result.teams.map((candidate) => (candidate === team ? { ...team, issueId } : candidate)),
      };
    }
  }
  return result;
}

/** "Checkout and Ledger", "A, B and C". @param {string[]} names */
function joinNames(names) {
  return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/**
 * @param {number} count
 * @param {string} noun
 */
function plural(count, noun) {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}
