// @ts-check
/**
 * Daily reminders for teams that still have to acknowledge a breaking change.
 *
 * Once a day (manifest: scheduledTrigger → src/reminders.js) Blast Radius
 * looks at every PR record. For each team that is still blocking a pull
 * request, it adds a comment to the team's migration work item that
 * @mentions the team owner, so Jira notifies them.
 *
 * Rules, so reminders help and never spam:
 *   - the first reminder comes only after a team has waited a full day;
 *   - at most one reminder per team per day;
 *   - at most 3 reminders for the same set of changes (new changes start over,
 *     because the team must look at them again anyway);
 *   - no reminders once a pull request is merged or declined, nor for pull
 *     requests with no activity for 14 days (probably abandoned);
 *   - at most 25 reminders per run, oldest waits first.
 *
 * The rules are pure functions (unit tested); createReminderJob does the
 * storage reads, Jira comments and logging.
 */
import { isAcknowledged, isOpen } from '../domain/pr-record.js';
import { reminderComment } from '../work-items/content.js';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/**
 * @typedef {Object} ReminderRules
 * @property {number} firstAfterHours     A team must have waited this long before its first reminder.
 * @property {number} minHoursBetween     Gap between two reminders to the same team. A little under
 *                                        24 h, because a daily trigger does not run at the exact same minute.
 * @property {number} maxPerChangeSet     Reminders for one set of changes.
 * @property {number} quietDaysToStop     No reminders for PRs without activity for this long.
 * @property {number} maxPerRun           Keeps one run short and predictable.
 */

/** @type {Readonly<ReminderRules>} */
export const REMINDER_RULES = Object.freeze({
  firstAfterHours: 24,
  minHoursBetween: 20,
  maxPerChangeSet: 3,
  quietDaysToStop: 14,
  maxPerRun: 25,
});

/** @typedef {import('../domain/pr-record.js').PrRecord} PrRecord */
/** @typedef {import('../domain/pr-record.js').TeamState} TeamState */
/** @typedef {import('../storage/stores.js').ReminderState} ReminderState */
/** @typedef {ReturnType<typeof import('../storage/stores.js').createStores>} Stores */

/**
 * A team that is still blocking a pull request.
 * @typedef {Object} WaitingTeam
 * @property {PrRecord} record
 * @property {TeamState & { issueId: string }} team
 * @property {number} waitingDays  Whole days waited so far (at least 1).
 * @property {number} waitingSince Milliseconds since 1970, for sorting.
 */

/**
 * Teams that have waited long enough to be reminded, oldest wait first.
 * Doesn't look at reminders already sent (that's nextReminderNumber).
 *
 * @param {PrRecord[]} records
 * @param {Date} now
 * @param {ReminderRules} [rules]
 * @returns {WaitingTeam[]}
 */
export function findWaitingTeams(records, now, rules = REMINDER_RULES) {
  const nowMs = now.getTime();
  /** @type {WaitingTeam[]} */
  const waiting = [];
  for (const record of records) {
    if (!isOpen(record)) continue;
    // A PR nobody has pushed to or acknowledged for weeks: stop reminding.
    const lastActivity = Date.parse(record.updatedAt);
    if (!(nowMs - lastActivity < rules.quietDaysToStop * DAY)) continue;

    for (const team of record.teams) {
      // Needs a work item to comment on (records saved before 5 Dec may lack
      // the id; it is filled in on the PR's next check) and an owner to mention.
      if (!team.active || isAcknowledged(team) || !team.issueId || !team.owner) continue;
      // Records saved before 8 Dec have no pendingSince: count from the PR's first check.
      const since = Date.parse(team.pendingSince ?? record.createdAt);
      if (Number.isNaN(since) || nowMs - since < rules.firstAfterHours * HOUR) continue;
      waiting.push({
        record,
        team: /** @type {TeamState & { issueId: string }} */ (team),
        waitingDays: Math.max(1, Math.floor((nowMs - since) / DAY)),
        waitingSince: since,
      });
    }
  }
  return waiting.sort((a, b) => a.waitingSince - b.waitingSince);
}

/**
 * Which reminder this would be (1, 2, …), or 0 when none is due now.
 *
 * @param {ReminderState | null} state  What was sent before (for any set of changes).
 * @param {TeamState} team
 * @param {Date} now
 * @param {ReminderRules} [rules]
 */
export function nextReminderNumber(state, team, now, rules = REMINDER_RULES) {
  // Reminders about an older set of changes don't count against the new one.
  if (!state || state.fingerprint !== team.fingerprint) return 1;
  if (state.sent >= rules.maxPerChangeSet) return 0;
  const hoursSinceLast = (now.getTime() - Date.parse(state.lastAt)) / HOUR;
  return hoursSinceLast >= rules.minHoursBetween ? state.sent + 1 : 0;
}

/**
 * @typedef {Object} ReminderRun
 * @property {number} waiting   Teams that have waited long enough.
 * @property {number} sent      Reminders added.
 * @property {number} notDue    Already reminded today, or all reminders used.
 * @property {number} failed    Comments or saves that failed (tried again next run).
 * @property {number} deferred  Left for the next run because of maxPerRun.
 */

/**
 * @param {Object} deps
 * @param {Stores} deps.stores
 * @param {{ addComment(issueId: string, body: object): Promise<void> }} deps.jira
 * @param {() => Date} deps.now
 * @param {{ info: Function, warn: Function }} deps.logger
 * @param {ReminderRules} [deps.rules]
 */
export function createReminderJob({ stores, jira, now, logger, rules = REMINDER_RULES }) {
  return {
    /**
     * Send the reminders that are due. Never throws for one team's failure:
     * each team is handled on its own, and the run is summarised in the logs.
     * @returns {Promise<ReminderRun>}
     */
    async run() {
      const at = now();
      const waiting = findWaitingTeams(await stores.listRecords(), at, rules);
      /** @type {ReminderRun} */
      const summary = { waiting: waiting.length, sent: 0, notDue: 0, failed: 0, deferred: 0 };

      for (const { record, team, waitingDays } of waiting) {
        if (summary.sent >= rules.maxPerRun) {
          summary.deferred += 1;
          continue;
        }
        const where = {
          repositoryName: record.repositoryName,
          pullRequestId: record.pullRequestId,
          team: team.consumerId,
          workItem: team.issueKey,
        };
        try {
          const state = await stores.getReminder(record.repository, record.pullRequestId, team.consumerId);
          const number = nextReminderNumber(state, team, at, rules);
          if (number === 0) {
            summary.notDue += 1;
            continue;
          }

          await jira.addComment(team.issueId, reminderComment(record, team, { waitingDays, number, max: rules.maxPerChangeSet }));
          // Saved only after the comment exists: a failed comment is simply tried again next run.
          await stores.saveReminder(record.repository, record.pullRequestId, team.consumerId, {
            fingerprint: team.fingerprint,
            sent: number,
            lastAt: at.toISOString(),
          });
          summary.sent += 1;
          logger.info('reminders.sent', { ...where, number, waitingDays });
        } catch (error) {
          summary.failed += 1;
          logger.warn('reminders.failed', { ...where, errorMessage: error instanceof Error ? error.message : String(error) });
        }
      }

      logger.info('reminders.run', { ...summary });
      return summary;
    },
  };
}
