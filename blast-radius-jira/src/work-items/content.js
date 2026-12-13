// @ts-check
/**
 * What the Jira work items Blast Radius creates look like: summary,
 * description and labels. Pure functions, no Jira calls.
 *
 *   Provider work item  (in the API's provider space, e.g. PAY)
 *     "API change: Simplify refunds: drop reason, require currency (PR #2)"
 *     Says which teams are affected, all breaking changes, link to the PR.
 *
 *   Migration work item (one per affected team, in that team's space, e.g. CHK)
 *     "Migrate Checkout for Payments API change (PR #2)"
 *     Says exactly what breaks for that team, what to do, how to acknowledge.
 *
 * Descriptions use Atlassian Document Format (ADF), the JSON format Jira's
 * REST API v3 expects for rich text.
 */
import crypto from 'node:crypto';
import { formatOperation } from '../domain/operations.js';
import { isSampleRecord } from '../demo/sample-data.js';

/** Every work item Blast Radius creates carries this label (easy to filter in Jira). */
export const APP_LABEL = 'blast-radius';
/** Jira rejects summaries longer than this. */
const MAX_SUMMARY = 255;
/** Long lists are cut so descriptions stay readable. */
const MAX_LIST_ITEMS = 30;

/** @typedef {import('../domain/pr-record.js').PrRecord} PrRecord */
/** @typedef {import('../domain/pr-record.js').TeamState} TeamState */
/** @typedef {import('../domain/payload.js').IncomingBreakingChange} IncomingBreakingChange */

/**
 * An id unique to one work item of one PR, e.g. "blast-radius-3f9a0c1d2e4b".
 * Before creating a work item we search for it, so a check that is retried
 * (or runs twice at once) finds the existing item instead of making a duplicate.
 *
 * Where it is kept: in the work item's hidden "blast-radius" issue property
 * (field `ref`), which manifest.yml indexes for search (jira:entityProperty),
 * so people don't see it. Work items created before 11 Dec 2026 carry it as a
 * visible label instead; the search looks in both places.
 *
 * @param {PrRecord} record
 * @param {string | null} consumerId  null for the provider work item.
 */
export function workItemRef(record, consumerId) {
  const identity = `${record.repository}|${record.pullRequestId}|${consumerId ?? '(provider)'}`;
  return `${APP_LABEL}-${crypto.createHash('sha256').update(identity).digest('hex').slice(0, 12)}`;
}

/**
 * The PR's web address. repositoryName is validated as "workspace/repo"
 * (letters, digits, . _ -), so it is safe to put in a URL as is.
 * Sample pull requests from the admin page's "Try it" tab have no page: null.
 * @param {PrRecord} record
 * @returns {string | null}
 */
export function pullRequestUrl(record) {
  if (isSampleRecord(record)) return null;
  return `https://bitbucket.org/${record.repositoryName}/pull-requests/${record.pullRequestId}`;
}

/** @param {PrRecord} record */
export function providerSummary(record) {
  return summary(`API change: ${record.title.trim() || `${apiName(record)} contract`} (PR #${record.pullRequestId})`);
}

/**
 * @param {PrRecord} record
 * @param {TeamState} team
 */
export function migrationSummary(record, team) {
  return summary(`Migrate ${team.team} for ${apiName(record)} change (PR #${record.pullRequestId})`);
}

/**
 * @param {PrRecord} record
 * @returns {object} ADF document
 */
export function providerDescription(record) {
  const teams = record.teams.filter((team) => team.active);
  return doc(
    paragraph(
      text(`Blast Radius found breaking changes to the ${apiName(record)} in `),
      link(pullRequestLabel(record), pullRequestUrl(record)),
      text('.'),
    ),
    heading('Affected teams'),
    teams.length > 0
      ? bulletList(teams.map((team) => [text(`${team.team} (${team.project}): ${plural(team.changes.length, 'breaking change')}`)]))
      : paragraph(text('No registered team is affected.')),
    heading('Breaking changes'),
    bulletList(uniqueChanges(teams.flatMap((team) => team.changes)).map(changeLine)),
    paragraph(
      text(
        `${plural(record.totalBreakingChanges, 'breaking change')} in this pull request in total. ` +
          'Each affected team gets a linked migration work item. The pull request passes once every affected team has acknowledged.',
      ),
    ),
    footer(),
  );
}

/**
 * @param {PrRecord} record
 * @param {TeamState} team
 * @returns {object} ADF document
 */
export function migrationDescription(record, team) {
  return doc(
    paragraph(
      text(`A pull request changes the ${apiName(record)} in a way that breaks operations ${team.team} uses: `),
      link(pullRequestLabel(record), pullRequestUrl(record)),
      text('.'),
    ),
    heading(`What breaks for ${team.team}`),
    bulletList(uniqueChanges(team.changes).map(changeLine)),
    heading('What to do'),
    bulletList([
      [text('Check how your integration uses these operations and plan the change.')],
      [text('Then click '), strong('Acknowledge'), text(' in the Blast Radius panel on this work item. Only the team owner registered in Blast Radius can acknowledge.')],
      [text('The pull request stays blocked until every affected team has acknowledged.')],
    ]),
    ...(record.providerIssueKey ? [paragraph(text(`Provider work item: ${record.providerIssueKey}`))] : []),
    footer(),
  );
}

/**
 * The comment added to a migration work item when its owner acknowledges.
 * Shows in the work item's activity: a permanent, visible audit trail.
 * @param {PrRecord} record
 * @param {string} teamName
 * @param {string} accountId
 * @param {'panel' | 'rovo'} [via]  Where the owner acknowledged.
 * @returns {object} ADF document
 */
export function acknowledgementComment(record, teamName, accountId, via = 'panel') {
  return doc(
    paragraph(
      text('✅ '),
      mention(accountId),
      text(` acknowledged the ${apiName(record)} changes for ${teamName} in `),
      link(pullRequestLabel(record), pullRequestUrl(record)),
      text(via === 'rovo' ? ', by asking the Blast Radius agent in Rovo.' : '.'),
    ),
    footer(),
  );
}

/**
 * The daily reminder on a migration work item whose team has not acknowledged
 * yet. It @mentions the team owner, so Jira notifies them.
 *
 * @param {PrRecord} record
 * @param {TeamState} team
 * @param {Object} details
 * @param {number} details.waitingDays  Whole days since the team started waiting (at least 1).
 * @param {number} details.number       Which reminder this is for these changes (1, 2, …).
 * @param {number} details.max          The last reminder number that will be sent.
 * @returns {object} ADF document
 */
export function reminderComment(record, team, { waitingDays, number, max }) {
  return doc(
    paragraph(
      text(`⏰ Reminder ${number} of ${max}: `),
      mention(team.owner),
      text(`, ${team.team} has not acknowledged the ${apiName(record)} changes in `),
      link(pullRequestLabel(record), pullRequestUrl(record)),
      text(` yet (waiting ${plural(waitingDays, 'day')}). Its Blast Radius check does not pass until every affected team has acknowledged.`),
    ),
    paragraph(
      text('Review what breaks in the Blast Radius panel on this work item, then click '),
      strong('Acknowledge'),
      text(team.issueKey ? `. You can also ask the Blast Radius agent in Rovo to "acknowledge ${team.issueKey}".` : '.'),
    ),
    ...(number >= max ? [paragraph(text('This is the last automatic reminder for these changes.'))] : []),
    footer(),
  );
}

/**
 * On a team's migration work item when the PR was merged before the team
 * acknowledged (the merge check was only "recommended", or was overridden).
 * @param {PrRecord} record
 * @param {TeamState} team
 * @returns {object} ADF document
 */
export function mergedEarlyComment(record, team) {
  return doc(
    paragraph(
      text('⚠️ '),
      mention(team.owner),
      text(`, `),
      link(pullRequestLabel(record), pullRequestUrl(record)),
      text(` was merged before ${team.team} acknowledged its breaking changes to the ${apiName(record)}.`),
    ),
    paragraph(
      text('The changes may already be live. Check your integration now: what breaks is listed in this work item and in the Blast Radius panel.'),
    ),
    footer(),
  );
}

/**
 * On each migration work item when the PR was declined.
 * @param {PrRecord} record
 * @returns {object} ADF document
 */
export function declinedComment(record) {
  return doc(
    paragraph(
      text('ℹ️ '),
      link(pullRequestLabel(record), pullRequestUrl(record)),
      text(' was declined, so these breaking changes will not ship. Nothing needs to be migrated for this pull request; this work item can be closed.'),
    ),
    footer(),
  );
}

/**
 * On the provider work item when the PR was merged or declined: the outcome
 * for every affected team, in one place.
 * @param {PrRecord} record  Already marked closed (markClosed).
 * @returns {object} ADF document
 */
export function providerClosedComment(record) {
  const late = record.closedWithoutAcknowledgement ?? [];
  const teams = record.teams.filter((team) => team.active).map((team) => team.team);
  let outcome;
  if (record.state === 'declined') outcome = ' was declined: these breaking changes will not ship.';
  else if (late.length > 0) outcome = ` was merged before ${late.join(', ')} acknowledged. Their migration work items have a warning.`;
  else outcome = teams.length > 0 ? ` was merged. Every affected team had acknowledged (${teams.join(', ')}).` : ' was merged.';
  return doc(
    paragraph(text(record.state === 'declined' ? 'ℹ️ ' : late.length > 0 ? '⚠️ ' : '✅ '), link(pullRequestLabel(record), pullRequestUrl(record)), text(outcome)),
    footer(),
  );
}

// ---------------------------------------------------------------------------
// Helpers

/** @param {PrRecord} record */
function apiName(record) {
  return record.apiName || 'API';
}

/** "vr-codegeist/payments-api PR #2: Simplify refunds" @param {PrRecord} record */
function pullRequestLabel(record) {
  const title = record.title.trim();
  return `${record.repositoryName} PR #${record.pullRequestId}${title ? `: ${title}` : ''}`;
}

/**
 * One line per change: "POST /refunds" in code style, then the detail.
 * @param {IncomingBreakingChange} change
 */
function changeLine(change) {
  return [code(formatOperation(change)), text(` ${change.detail}`)];
}

/**
 * The same change can reach several teams; list it once.
 * @param {IncomingBreakingChange[]} changes
 */
function uniqueChanges(changes) {
  const seen = new Set();
  return changes.filter((change) => {
    const id = `${change.contractFile}|${change.method}|${change.path}|${change.kind}|${change.detail}`;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

/** One line, no line breaks, within Jira's limit. @param {string} value */
function summary(value) {
  const clean = value.replace(/\s+/g, ' ').trim();
  return clean.length <= MAX_SUMMARY ? clean : `${clean.slice(0, MAX_SUMMARY - 1)}…`;
}

/** @param {number} count @param {string} noun */
function plural(count, noun) {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

function footer() {
  return paragraph(em('Added automatically by Blast Radius.'));
}

// --- Minimal ADF builders ---------------------------------------------------
// ADF rejects empty text nodes, so text() never returns one with "".

/** @param {...object} content */
function doc(...content) {
  return { type: 'doc', version: 1, content };
}
/** @param {...(object | null)} content */
function paragraph(...content) {
  return { type: 'paragraph', content: content.filter(Boolean) };
}
/** @param {string} value */
function heading(value) {
  return { type: 'heading', attrs: { level: 3 }, content: [text(value)] };
}
/**
 * @param {Array<Array<object | null>>} items  Each item is the inline content of one line.
 */
function bulletList(items) {
  const shown = items.slice(0, MAX_LIST_ITEMS);
  if (items.length > MAX_LIST_ITEMS) shown.push([text(`…and ${items.length - MAX_LIST_ITEMS} more.`)]);
  if (shown.length === 0) shown.push([text('None.')]);
  return { type: 'bulletList', content: shown.map((inline) => ({ type: 'listItem', content: [paragraph(...inline)] })) };
}
/** @param {string} value */
function text(value) {
  return value ? { type: 'text', text: value } : null;
}
/** @param {string} value */
function strong(value) {
  return { type: 'text', text: value, marks: [{ type: 'strong' }] };
}
/** @param {string} value */
function em(value) {
  return { type: 'text', text: value, marks: [{ type: 'em' }] };
}
/** @param {string} value */
function code(value) {
  return { type: 'text', text: value, marks: [{ type: 'code' }] };
}
/** An @mention: Jira notifies the person. @param {string} accountId */
function mention(accountId) {
  return { type: 'mention', attrs: { id: accountId } };
}
/** @param {string} value @param {string | null} href */
function link(value, href) {
  // No address (a sample pull request): plain text instead of a dead link.
  if (!href) return text(value);
  return { type: 'text', text: value, marks: [{ type: 'link', attrs: { href } }] };
}
