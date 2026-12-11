// @ts-check
/**
 * What the Blast Radius panel on a work item shows, and the Acknowledge action.
 *
 *   Migration work item (e.g. CHK-1): the PR, exactly what breaks for this
 *     team, the status, and an Acknowledge button for the team owner.
 *   Provider work item (e.g. PAY-1): every affected team and whether it has
 *     acknowledged, plus the current merge check message.
 *
 * Security: the work item id and the user's account id come from the Forge
 * context (set by Atlassian, not by the browser), never from the request
 * payload. Only the owner registered for the team can acknowledge
 * (domain/pr-record.js → acknowledge).
 *
 * src/panel.js exposes these as Forge resolvers. Pure logic + storage; unit tested.
 */
import { acknowledge, isAcknowledged } from '../domain/pr-record.js';
import { buildVerdict } from '../domain/verdict.js';
import { formatOperation } from '../domain/operations.js';
import { pullRequestUrl, acknowledgementComment } from '../work-items/content.js';
import { isSampleRecord } from '../demo/sample-data.js';

/** @typedef {ReturnType<typeof import('../storage/stores.js').createStores>} Stores */
/** @typedef {import('../domain/pr-record.js').PrRecord} PrRecord */
/** @typedef {import('../domain/pr-record.js').TeamState} TeamState */

/**
 * @typedef {'waiting' | 'acknowledged' | 'not_affected'} TeamStatus
 *   not_affected: a later push no longer breaks anything this team uses.
 */

/**
 * @typedef {Object} TeamView
 * @property {string} consumerId
 * @property {string} name
 * @property {string} project
 * @property {string} owner              Account id of the team owner.
 * @property {string | null} issueKey
 * @property {TeamStatus} status
 * @property {{ accountId: string, at: string } | null} acknowledgement
 * @property {Array<{ operation: string, detail: string }>} changes
 */

/**
 * @typedef {Object} PanelView
 * @property {'migration' | 'provider'} role
 * @property {{ id: number, title: string, url: string | null, sample: boolean, repositoryName: string, sourceBranch: string,
 *             state: 'open' | 'merged' | 'declined', closedAt: string | null, mergedBeforeAcknowledgement: string[] }} pullRequest
 * @property {string} apiName
 * @property {string} updatedAt          When this PR's record last changed (ISO).
 * @property {TeamView | null} team      The team (migration work items only).
 * @property {boolean} canAcknowledge    The current user may click Acknowledge now.
 * @property {TeamView[]} teams          All teams (provider work item only; [] otherwise).
 * @property {string} verdictMessage     The current merge check message (provider only).
 * @property {boolean} passing           Whether the PR's check would pass now.
 */

/**
 * Ack errors shown to the user, by reason.
 * @type {Record<string, string>}
 */
const ACK_ERRORS = {
  not_owner: 'Only the team owner registered in Blast Radius can acknowledge. Ask a Jira admin to check the registry if this is wrong.',
  not_active: 'This team is no longer affected by the pull request, so there is nothing to acknowledge.',
  unknown_team: 'This work item no longer matches a team in the pull request.',
  provider: 'Acknowledgements are made on each team\'s migration work item.',
  not_found: 'Blast Radius has no data for this work item.',
};

/**
 * @param {Object} deps
 * @param {Stores} deps.stores
 * @param {() => Date} deps.now
 * @param {{ addComment(issueId: string, body: object): Promise<void> } | null} [deps.jira]
 *        Adds the "acknowledged" comment to the work item; null = don't.
 * @param {{ info: Function, warn: Function }} [deps.logger]
 */
export function createPanelActions({ stores, now, jira = null, logger = { info() {}, warn() {} } }) {
  /**
   * Find the record and team for a work item.
   * @param {string} issueId
   */
  async function lookup(issueId) {
    const link = await stores.getIssueLink(issueId);
    if (!link) return null;
    const record = await stores.getRecord(link.repository, link.pullRequestId);
    if (!record) return null;
    return { link, record };
  }

  return {
    /**
     * The panel's content for a work item, or null when it isn't a Blast Radius work item.
     * @param {string} issueId
     * @param {string} accountId  The user looking at the panel.
     * @returns {Promise<PanelView | null>}
     */
    async load(issueId, accountId) {
      const found = await lookup(issueId);
      return found ? toView(found.record, found.link.consumerId, accountId) : null;
    },

    /**
     * The owner acknowledges this team's changes.
     * Re-reads the record first, so it acts on the latest state.
     *
     * Used by the panel's Acknowledge button AND by the Rovo action
     * "acknowledge-change" (src/rovo/actions.js), so both make exactly the
     * same checks, save the same way and add the same comment.
     * @param {string} issueId
     * @param {string} accountId
     * @param {{ via?: 'panel' | 'rovo' }} [options]
     * @returns {Promise<{ ok: true, view: PanelView, record: PrRecord, acknowledgedNow: boolean } | { ok: false, error: string }>}
     */
    async acknowledge(issueId, accountId, { via = 'panel' } = {}) {
      const found = await lookup(issueId);
      if (!found) return { ok: false, error: ACK_ERRORS.not_found };
      const { record, link } = found;
      if (link.consumerId === null) return { ok: false, error: ACK_ERRORS.provider };

      const result = acknowledge(record, link.consumerId, accountId, now(), via);
      if (result.error === 'already_acknowledged') {
        // Clicked twice, or in two tabs: not an error, just show the current state.
        return { ok: true, view: toView(record, link.consumerId, accountId), record, acknowledgedNow: false };
      }
      if (!result.record) return { ok: false, error: ACK_ERRORS[result.error] };

      await stores.saveRecord(result.record);
      const view = toView(result.record, link.consumerId, accountId);
      logger.info('panel.acknowledged', {
        issueId,
        accountId,
        team: link.consumerId,
        repositoryName: record.repositoryName,
        pullRequestId: record.pullRequestId,
        via,
      });

      // A visible comment on the work item as well. Best effort: the
      // acknowledgement is already saved, so a failed comment changes nothing.
      if (jira && view.team) {
        try {
          await jira.addComment(issueId, acknowledgementComment(result.record, view.team.name, accountId, via));
        } catch (error) {
          logger.warn('panel.comment_failed', { issueId, errorMessage: error instanceof Error ? error.message : String(error) });
        }
      }
      return { ok: true, view, record: result.record, acknowledgedNow: true };
    },

    /**
     * The short status shown on the collapsed panel, e.g. "Waiting" or "2/2 acknowledged".
     * @param {string} issueId
     * @returns {Promise<{ label: string, type: 'default' | 'inprogress' | 'moved' | 'new' | 'removed' | 'success' } | null>}
     */
    async status(issueId) {
      const found = await lookup(issueId);
      if (!found) return null;
      const { record, link } = found;
      if (record.state === 'declined') return { label: 'PR declined', type: 'default' };
      if (link.consumerId === null) {
        if (record.state === 'merged') {
          return (record.closedWithoutAcknowledgement ?? []).length > 0
            ? { label: 'Merged early', type: 'removed' }
            : { label: 'Merged', type: 'success' };
        }
        const active = record.teams.filter((team) => team.active);
        const acked = active.filter(isAcknowledged).length;
        if (active.length === 0) return { label: 'No teams affected', type: 'default' };
        return acked === active.length
          ? { label: 'All acknowledged', type: 'success' }
          : { label: `${acked}/${active.length} acknowledged`, type: 'moved' };
      }
      const team = record.teams.find((candidate) => candidate.consumerId === link.consumerId);
      const status = team ? teamStatus(team) : 'not_affected';
      if (status === 'acknowledged') return { label: 'Acknowledged', type: 'success' };
      if (status === 'waiting') {
        return record.state === 'merged' ? { label: 'Merged before acknowledgement', type: 'removed' } : { label: 'Needs acknowledgement', type: 'moved' };
      }
      return { label: 'Not affected any more', type: 'default' };
    },
  };
}

/**
 * @param {TeamState} team
 * @returns {TeamStatus}
 */
function teamStatus(team) {
  if (!team.active) return 'not_affected';
  return isAcknowledged(team) ? 'acknowledged' : 'waiting';
}

/**
 * @param {TeamState} team
 * @returns {TeamView}
 */
function toTeamView(team) {
  const status = teamStatus(team);
  return {
    consumerId: team.consumerId,
    name: team.team,
    project: team.project,
    owner: team.owner,
    issueKey: team.issueKey,
    status,
    acknowledgement:
      status === 'acknowledged' && team.acknowledgement
        ? { accountId: team.acknowledgement.accountId, at: team.acknowledgement.at }
        : null,
    changes: team.changes.map((change) => ({ operation: formatOperation(change), detail: change.detail })),
  };
}

/**
 * @param {PrRecord} record
 * @param {string | null} consumerId
 * @param {string} accountId
 * @returns {PanelView}
 */
function toView(record, consumerId, accountId) {
  const verdict = buildVerdict(record);
  const teamState = consumerId === null ? null : record.teams.find((candidate) => candidate.consumerId === consumerId) ?? null;
  const team = teamState ? toTeamView(teamState) : null;
  return {
    role: consumerId === null ? 'provider' : 'migration',
    pullRequest: {
      id: record.pullRequestId,
      title: record.title,
      url: pullRequestUrl(record),
      // A Try it sample has no Bitbucket page; its check runs again from the Try it tab.
      sample: isSampleRecord(record),
      repositoryName: record.repositoryName,
      sourceBranch: record.sourceBranch,
      state: record.state ?? 'open',
      closedAt: record.closedAt ?? null,
      mergedBeforeAcknowledgement: record.state === 'merged' ? record.closedWithoutAcknowledgement ?? [] : [],
    },
    apiName: record.apiName || 'API',
    updatedAt: record.updatedAt,
    team,
    // A declined PR ships nothing, so there is nothing to acknowledge. After a merge the
    // owner can still acknowledge, to record that the team has handled the change.
    canAcknowledge: team !== null && team.status === 'waiting' && team.owner === accountId && record.state !== 'declined',
    teams: consumerId === null ? record.teams.filter((t) => t.active).map(toTeamView) : [],
    // On the provider work item itself, "Details in PAY-1." would point to the page
    // the person is already on, so it is left out there.
    verdictMessage:
      consumerId === null
        ? verdict.message.replace(record.providerIssueKey ? ` Details in ${record.providerIssueKey}.` : '', '')
        : '',
    passing: verdict.verdict === 'passed',
  };
}
