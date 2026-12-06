// @ts-check
/**
 * A small client for the few Jira Cloud REST API calls Blast Radius needs to
 * create and link work items.
 *
 * Like the Bitbucket app's client, it does NOT import @forge/api. It receives
 * a `request` function (in production: `api.asApp().requestJira`), so it is
 * unit tested with fake replies.
 *
 * Scopes needed (declared in manifest.yml):
 *   read:jira-work   → getIssue, findIssueKeyByLabel
 *   write:jira-work  → getIssueTypeId (create metadata), createIssue, linkIssues
 *
 * Every value put into a path is checked and URL-encoded here, which is why
 * src/ingest.js may wrap paths with assumeTrustedRoute.
 */

/** Jira work item key, e.g. "PAY-12". */
const ISSUE_KEY = /^[A-Z][A-Z0-9_]{0,9}-[1-9][0-9]{0,8}$/;
/** Jira space (project) key, e.g. "PAY". */
const PROJECT_KEY = /^[A-Z][A-Z0-9_]{0,9}$/;
/** Our own labels only ever use these characters (safe inside JQL quotes). */
const LABEL = /^[a-z0-9-]{1,64}$/;
/** The link type every Jira site has by default. */
const LINK_TYPE = 'Relates';

/**
 * Error for any Jira API call that didn't succeed.
 * `status` is the HTTP status (0 when the reply was unusable).
 * `details` holds Jira's own error text (safe to log: no secrets, no user content).
 */
export class JiraApiError extends Error {
  /**
   * @param {number} status
   * @param {string} message
   * @param {string[]} [details]
   */
  constructor(status, message, details = []) {
    super(message);
    this.name = 'JiraApiError';
    this.status = status;
    this.details = details;
  }
}

/**
 * The minimal shape of a fetch-style response that we rely on.
 * @typedef {{ ok: boolean, status: number, text(): Promise<string> }} ApiResponse
 */

/**
 * Sends a request to a Jira REST path such as "/rest/api/3/issue".
 * @typedef {(path: string, init: { method: string, headers: Record<string, string>, body?: string }) => Promise<ApiResponse>} RequestFn
 */

/**
 * @typedef {Object} NewIssue
 * @property {string} projectKey
 * @property {string} issueTypeId
 * @property {string} summary
 * @property {object} description          Atlassian Document Format (ADF).
 * @property {string[]} labels
 * @property {string | null} [assigneeAccountId]
 */

/**
 * @param {RequestFn} request
 */
export function createJiraApi(request) {
  /**
   * Send a request; parse JSON; throw JiraApiError on failure.
   * @param {string} method
   * @param {string} path
   * @param {unknown} [body]
   * @returns {Promise<any>}
   */
  async function call(method, path, body) {
    /** @type {Record<string, string>} */
    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';

    const response = await request(path, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await response.text();
    if (!response.ok) {
      // The path is logged without its query string; it holds no secrets.
      throw new JiraApiError(response.status, `${method} ${path.split('?')[0]} failed with ${response.status}`, readErrors(text));
    }
    if (text === '') return null;
    try {
      return JSON.parse(text);
    } catch {
      throw new JiraApiError(0, `${method} ${path.split('?')[0]} returned invalid JSON`);
    }
  }

  return {
    /**
     * Does this work item exist (and can the app see it)?
     * Returns its current key (Jira follows moved items to their new key), or null.
     * @param {string} key
     * @returns {Promise<string | null>}
     */
    async getIssueKey(key) {
      assertMatches(key, ISSUE_KEY, 'work item key');
      try {
        const issue = await call('GET', `/rest/api/3/issue/${encodeURIComponent(key)}?fields=summary`);
        return typeof issue?.key === 'string' ? issue.key : null;
      } catch (error) {
        if (error instanceof JiraApiError && error.status === 404) return null;
        throw error;
      }
    },

    /**
     * The oldest work item carrying `label`, or null.
     * Used so a retried check never creates the same work item twice.
     * @param {string} label
     * @returns {Promise<string | null>}
     */
    async findIssueKeyByLabel(label) {
      assertMatches(label, LABEL, 'label');
      const result = await call('POST', '/rest/api/3/search/jql', {
        jql: `labels = "${label}" ORDER BY created ASC`,
        fields: ['summary'],
        maxResults: 1,
      });
      const key = result?.issues?.[0]?.key;
      return typeof key === 'string' ? key : null;
    },

    /**
     * The work item type to use in a space: "Task" if it exists, otherwise the
     * first standard (non sub-task) type the app may create there.
     * @param {string} projectKey
     * @returns {Promise<string>}
     */
    async getIssueTypeId(projectKey) {
      assertMatches(projectKey, PROJECT_KEY, 'space key');
      const result = await call('GET', `/rest/api/3/issue/createmeta/${encodeURIComponent(projectKey)}/issuetypes?maxResults=50`);
      /** @type {Array<{ id: string, name: string, subtask?: boolean, hierarchyLevel?: number }>} */
      const types = Array.isArray(result?.issueTypes) ? result.issueTypes : [];
      const standard = types.filter((type) => !type.subtask && (type.hierarchyLevel ?? 0) === 0);
      const chosen = standard.find((type) => type.name.toLowerCase() === 'task') ?? standard[0];
      if (!chosen) {
        throw new JiraApiError(0, `No work item type the app can create in space ${projectKey}`);
      }
      return chosen.id;
    },

    /**
     * Create a work item and return its key.
     * If the assignee can't be assigned in that space, the work item is created
     * unassigned rather than not at all.
     * @param {NewIssue} issue
     * @returns {Promise<string>}
     */
    async createIssue(issue) {
      assertMatches(issue.projectKey, PROJECT_KEY, 'space key');
      /** @param {boolean} withAssignee */
      const fields = (withAssignee) => ({
        project: { key: issue.projectKey },
        issuetype: { id: issue.issueTypeId },
        summary: issue.summary,
        description: issue.description,
        labels: issue.labels,
        ...(withAssignee && issue.assigneeAccountId ? { assignee: { id: issue.assigneeAccountId } } : {}),
      });

      let created;
      try {
        created = await call('POST', '/rest/api/3/issue', { fields: fields(true) });
      } catch (error) {
        const assigneeRejected =
          error instanceof JiraApiError && error.status === 400 && error.details.some((d) => d.startsWith('assignee'));
        if (!assigneeRejected || !issue.assigneeAccountId) throw error;
        created = await call('POST', '/rest/api/3/issue', { fields: fields(false) });
      }
      if (typeof created?.key !== 'string') throw new JiraApiError(0, 'Created work item has no key');
      return created.key;
    },

    /**
     * Link two work items with the standard "Relates" link.
     * @param {string} fromKey
     * @param {string} toKey
     */
    async linkIssues(fromKey, toKey) {
      assertMatches(fromKey, ISSUE_KEY, 'work item key');
      assertMatches(toKey, ISSUE_KEY, 'work item key');
      await call('POST', '/rest/api/3/issueLink', {
        type: { name: LINK_TYPE },
        inwardIssue: { key: fromKey },
        outwardIssue: { key: toKey },
      });
    },
  };
}

/**
 * Turn Jira's error body into short strings like "assignee: User cannot be assigned".
 * @param {string} text
 * @returns {string[]}
 */
function readErrors(text) {
  try {
    const body = JSON.parse(text);
    const messages = Array.isArray(body?.errorMessages) ? body.errorMessages.map(String) : [];
    const fields =
      body?.errors && typeof body.errors === 'object'
        ? Object.entries(body.errors).map(([field, message]) => `${field}: ${String(message)}`)
        : [];
    return [...fields, ...messages].map((line) => line.slice(0, 200)).slice(0, 5);
  } catch {
    return [];
  }
}

/**
 * @param {string} value
 * @param {RegExp} pattern
 * @param {string} what
 */
function assertMatches(value, pattern, what) {
  if (typeof value !== 'string' || !pattern.test(value)) {
    throw new JiraApiError(0, `Invalid ${what}`);
  }
}
