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
 *   read:jira-work   → getIssue, findWorkItemByRef, listProjects
 *   write:jira-work  → getIssueTypeId (create metadata), createIssue, linkIssues, setIssueProperty, addComment
 *
 * Every value put into a path is checked and URL-encoded here, which is why
 * src/ingest.js may wrap paths with assumeTrustedRoute.
 */

/** Jira work item key, e.g. "PAY-12". */
const ISSUE_KEY = /^[A-Z][A-Z0-9_]{0,9}-[1-9][0-9]{0,8}$/;
/** Jira space (project) key, e.g. "PAY". */
const PROJECT_KEY = /^[A-Z][A-Z0-9_]{0,9}$/;
/** Our own work item ids (and old labels) only use these characters (safe inside JQL quotes). */
const REF = /^[a-z0-9-]{1,64}$/;
/** Jira work item id: digits only. Unlike the key, it never changes. */
const ISSUE_ID = /^[1-9][0-9]{0,17}$/;
/** Our own issue property keys. */
const PROPERTY_KEY = /^[a-z0-9-]{1,64}$/;
/** The link type every Jira site has by default. */
const LINK_TYPE = 'Relates';
/** listProjects returns at most this many spaces (one page). */
export const MAX_PROJECTS = 50;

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
 * A work item's permanent id and its (changeable) key.
 * @typedef {{ id: string, key: string }} IssueRef
 */

/**
 * @typedef {Object} NewIssue
 * @property {string} projectKey
 * @property {string} issueTypeId
 * @property {string} summary
 * @property {object} description          Atlassian Document Format (ADF).
 * @property {string[]} labels
 * @property {string | null} [assigneeAccountId]
 * @property {Array<{ key: string, value: object }>} [properties]
 *           Issue properties set in the same request that creates the work item,
 *           so a work item never exists without them.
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
     * Spaces where the caller (the app) may create work items, sorted by name.
     * Software and business spaces only: service desks use request types instead.
     * Used by the admin page's "Try it" tab to offer spaces for the sample.
     * @returns {Promise<Array<{ key: string, name: string }>>}
     */
    async listProjects() {
      const result = await call(
        'GET',
        `/rest/api/3/project/search?action=create&typeKey=${encodeURIComponent('software,business')}&orderBy=name&maxResults=${MAX_PROJECTS}`,
      );
      /** @type {unknown[]} */
      const values = Array.isArray(result?.values) ? result.values : [];
      return values
        .map((value) => /** @type {{ key?: unknown, name?: unknown }} */ (value))
        .filter((p) => typeof p.key === 'string' && PROJECT_KEY.test(p.key) && typeof p.name === 'string')
        .map((p) => ({ key: /** @type {string} */ (p.key), name: /** @type {string} */ (p.name) }));
    },

    /**
     * Does this work item exist (and can the app see it)?
     * Returns its id and current key (Jira follows moved items to their new key), or null.
     * @param {string} key
     * @returns {Promise<IssueRef | null>}
     */
    async getIssue(key) {
      assertMatches(key, ISSUE_KEY, 'work item key');
      try {
        return toIssueRef(await call('GET', `/rest/api/3/issue/${encodeURIComponent(key)}?fields=summary`));
      } catch (error) {
        if (error instanceof JiraApiError && error.status === 404) return null;
        throw error;
      }
    },

    /**
     * The oldest work item Blast Radius made with this id, or null.
     * Used so a retried check never creates the same work item twice.
     *
     * The id is in the hidden issue property `propertyKey` (field `ref`,
     * searchable because manifest.yml indexes it), or, on work items created
     * before 11 Dec 2026, in a label. Both are searched. If Jira refuses the
     * property search (400: its index isn't ready, for example right after an
     * upgrade), the label search alone is used, so creating work items never
     * stops working.
     * @param {string} propertyKey
     * @param {string} ref
     * @returns {Promise<IssueRef | null>}
     */
    async findWorkItemByRef(propertyKey, ref) {
      assertMatches(propertyKey, PROPERTY_KEY, 'property key');
      assertMatches(ref, REF, 'work item id');
      /** @param {string} jql */
      const search = async (jql) => {
        const result = await call('POST', '/rest/api/3/search/jql', { jql, fields: ['summary'], maxResults: 1 });
        return result?.issues?.[0] ? toIssueRef(result.issues[0]) : null;
      };
      try {
        return await search(`issue.property[${propertyKey}].ref = "${ref}" OR labels = "${ref}" ORDER BY created ASC`);
      } catch (error) {
        if (!(error instanceof JiraApiError) || error.status !== 400) throw error;
        return search(`labels = "${ref}" ORDER BY created ASC`);
      }
    },

    /**
     * Store a small JSON value on a work item (a Jira "issue property").
     * Blast Radius tags its work items this way so its panel shows only on them.
     * @param {string} issueId
     * @param {string} propertyKey
     * @param {object} value
     */
    async setIssueProperty(issueId, propertyKey, value) {
      assertMatches(issueId, ISSUE_ID, 'work item id');
      assertMatches(propertyKey, PROPERTY_KEY, 'property key');
      await call('PUT', `/rest/api/3/issue/${issueId}/properties/${propertyKey}`, value);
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
     * @returns {Promise<IssueRef>}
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

      const properties = issue.properties ?? [];
      for (const property of properties) assertMatches(property.key, PROPERTY_KEY, 'property key');
      /** @param {boolean} withAssignee */
      const body = (withAssignee) => ({ fields: fields(withAssignee), ...(properties.length > 0 ? { properties } : {}) });

      let created;
      try {
        created = await call('POST', '/rest/api/3/issue', body(true));
      } catch (error) {
        const assigneeRejected =
          error instanceof JiraApiError && error.status === 400 && error.details.some((d) => d.startsWith('assignee'));
        if (!assigneeRejected || !issue.assigneeAccountId) throw error;
        created = await call('POST', '/rest/api/3/issue', body(false));
      }
      return toIssueRef(created);
    },

    /**
     * Add a comment (ADF body) to a work item.
     * @param {string} issueId
     * @param {object} body  Atlassian Document Format.
     */
    async addComment(issueId, body) {
      assertMatches(issueId, ISSUE_ID, 'work item id');
      await call('POST', `/rest/api/3/issue/${issueId}/comment`, { body });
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
 * Read { id, key } from a Jira reply, checking both look right.
 * @param {any} issue
 * @returns {IssueRef}
 */
function toIssueRef(issue) {
  const id = String(issue?.id ?? '');
  const key = issue?.key;
  if (!ISSUE_ID.test(id) || typeof key !== 'string' || !ISSUE_KEY.test(key)) {
    throw new JiraApiError(0, 'Jira returned a work item without a valid id and key');
  }
  return { id, key };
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
