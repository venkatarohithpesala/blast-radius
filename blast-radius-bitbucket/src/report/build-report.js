// @ts-check
/**
 * The Blast Radius report shown on a pull request (Bitbucket Code Insights).
 *
 * Bitbucket shows a report in the pull request's "Reports" panel: a title, a
 * short summary, a pass/fail result and up to 10 data fields. Each finding
 * ("annotation") is also shown on its line of the changed file in the diff.
 *
 * For Blast Radius:
 *   report     → "4 breaking API changes affect Checkout and Ledger…", with
 *                 counts, teams, who still has to acknowledge, work items.
 *   annotation → one per breaking change, on the line of the operation in
 *                 openapi.yaml: what changed, and which teams it breaks.
 *
 * This file only builds the data (pure, unit tested); publish-report.js sends it.
 */
import { lineOfOperation } from './operation-lines.js';

/** One report per commit; re-running the check replaces it. */
export const REPORT_ID = 'blast-radius';
/** Bitbucket allows at most 1000 annotations per report. */
export const MAX_ANNOTATIONS = 1000;
/** Keep texts comfortably short for the Bitbucket UI. */
const MAX_SUMMARY = 450;
const MAX_DETAILS = 2000;

/** @typedef {import('../analyse-pull-request.js').PullRequestAnalysis} PullRequestAnalysis */
/** @typedef {import('../jira/jira-client.js').JiraVerdict} JiraVerdict */
/** @typedef {import('../jira/jira-client.js').TeamSummary} TeamSummary */
/** @typedef {import('./operation-lines.js').OperationLines} OperationLines */

/**
 * @typedef {Object} ReportData
 * @property {string} title
 * @property {'BOOLEAN'|'NUMBER'|'TEXT'} type
 * @property {boolean | number | string} value
 */

/**
 * @typedef {Object} Report  Body of PUT …/commit/{commit}/reports/{reportId}.
 * @property {string} title
 * @property {string} details
 * @property {'BUG'} report_type
 * @property {string} reporter
 * @property {'PASSED'|'FAILED'} result
 * @property {ReportData[]} data
 */

/**
 * @typedef {Object} Annotation  One element of POST …/reports/{reportId}/annotations.
 * @property {string} external_id
 * @property {'BUG'} annotation_type
 * @property {string} path
 * @property {number} [line]      Omitted when unknown: Bitbucket then shows it at the top of the file.
 * @property {string} summary
 * @property {string} details
 * @property {'CRITICAL'|'HIGH'|'MEDIUM'|'LOW'} severity
 * @property {'PASSED'|'FAILED'} result
 */

/**
 * @param {Object} input
 * @param {PullRequestAnalysis} input.analysis
 * @param {JiraVerdict | null} input.verdict   Jira's answer, or null when Jira wasn't asked.
 * @param {boolean} input.success              The merge check's own result.
 * @param {string} input.message               The merge check's message.
 * @returns {{ report: Report, annotations: Annotation[] }}
 */
export function buildReport({ analysis, verdict, success, message }) {
  const teams = verdict?.teams ?? [];
  const changes = analysis.breakingChanges;
  const pending = teams.filter((team) => !team.acknowledged);

  /** @type {ReportData[]} */
  const data = [
    { title: 'Safe to merge', type: 'BOOLEAN', value: success },
    { title: 'Breaking changes', type: 'NUMBER', value: changes.length },
    { title: 'Affected teams', type: 'TEXT', value: teams.length > 0 ? teams.map((t) => t.team).join(', ') : 'None' },
  ];
  if (teams.length > 0) {
    data.push({ title: 'Acknowledged', type: 'TEXT', value: `${teams.length - pending.length} of ${teams.length}` });
  }
  if (pending.length > 0) {
    data.push({ title: 'Waiting for', type: 'TEXT', value: pending.map(describeTeam).join(', ') });
  }
  if (verdict?.providerWorkItem) {
    data.push({ title: 'Provider work item', type: 'TEXT', value: verdict.providerWorkItem });
  }
  if (analysis.contracts.length > 0) {
    data.push({ title: 'Contracts checked', type: 'TEXT', value: analysis.contracts.map((c) => c.file).join(', ') });
  }

  /** @type {Report} */
  const report = {
    title: 'Blast Radius: API contract impact',
    // Jira's message is the short status ("Waiting for …"); the merge check's own
    // message also lists the changes, which the annotations already show.
    details: truncate(reportDetails(analysis, teams, verdict?.message || message), MAX_DETAILS),
    report_type: 'BUG',
    reporter: 'Blast Radius',
    result: success ? 'PASSED' : 'FAILED',
    data: data.slice(0, 10),
  };

  const annotations = changes.slice(0, MAX_ANNOTATIONS).map((change, index) => {
    const operation = `${change.method} ${change.path}`;
    const users = teams.filter((team) => team.operations.some((used) => sameOperation(used, change.method, change.path)));
    const waiting = users.filter((team) => !team.acknowledged);
    const line = lineOfOperation(analysis.operationLines[change.contractFile] ?? {}, change.method, change.path);

    const breaks = users.length > 0 ? ` Breaks ${users.map(describeTeam).join(', ')}.` : '';
    const usedBy =
      users.length === 0
        ? 'No registered team uses this operation.'
        : `Used by: ${users.map((team) => `${describeTeam(team)} (${team.acknowledged ? 'acknowledged' : 'waiting for acknowledgement'})`).join('; ')}.`;
    const next =
      waiting.length > 0
        ? ' Each team acknowledges in the Blast Radius panel on its Jira work item; the check passes once all have.'
        : '';

    /** @type {Annotation} */
    const annotation = {
      external_id: `blast-radius-${index + 1}`,
      annotation_type: 'BUG',
      path: change.contractFile,
      ...(line ? { line } : {}),
      summary: truncate(`Breaking: ${operation}: ${change.detail}.${breaks}`, MAX_SUMMARY),
      details: truncate(`${change.detail}. ${usedBy}${next}`, MAX_DETAILS),
      severity: waiting.length > 0 ? 'HIGH' : users.length > 0 ? 'MEDIUM' : 'LOW',
      result: waiting.length > 0 ? 'FAILED' : 'PASSED',
    };
    return annotation;
  });

  return { report, annotations };
}

/**
 * The report's summary sentence(s).
 * @param {PullRequestAnalysis} analysis
 * @param {TeamSummary[]} teams
 * @param {string} message  The merge check message (already explains the verdict).
 */
function reportDetails(analysis, teams, message) {
  if (analysis.problems.length > 0) return analysis.problems.join(' ');
  const count = analysis.breakingChanges.length;
  if (count === 0) return `No breaking API changes in ${analysis.contracts.map((c) => c.file).join(', ')}.`;
  const files = [...new Set(analysis.breakingChanges.map((c) => c.contractFile))].join(', ');
  const who = teams.length > 0 ? ` affect ${joinNames(teams.map((t) => t.team))}` : '';
  return `${count} breaking API ${count === 1 ? 'change' : 'changes'} in ${files}${who}. ${message}`;
}

/**
 * Does "GET /refunds/{id}" (from Jira) name the same operation as GET /refunds/{refundId}?
 * Path parameter names don't matter.
 * @param {string} text
 * @param {string} method
 * @param {string} path
 */
function sameOperation(text, method, path) {
  const normalise = (/** @type {string} */ value) => value.replace(/\{[^}]*\}/g, '{}');
  return normalise(text) === normalise(`${method.toUpperCase()} ${path}`);
}

/** "Ledger (LED-1)", or "Ledger" before its work item exists. @param {TeamSummary} team */
function describeTeam(team) {
  return team.workItem ? `${team.team} (${team.workItem})` : team.team;
}

/** "Checkout and Ledger", "A, B and C". @param {string[]} names */
function joinNames(names) {
  return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** @param {string} text @param {number} max */
function truncate(text, max) {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}
