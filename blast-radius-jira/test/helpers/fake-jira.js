/**
 * An in-memory stand-in for the few Jira REST endpoints Blast Radius calls.
 * It answers like Jira Cloud does (status codes, error body shape), records
 * every call, and can be told to fail specific calls.
 *
 *   const jira = createFakeJira({ assignable: [CHECKOUT_OWNER] });
 *   createJiraApi(jira.request)
 */

/** Work item types every demo space offers (like a default software space). */
const ISSUE_TYPES = [
  { id: '10000', name: 'Epic', subtask: false, hierarchyLevel: 1 },
  { id: '10001', name: 'Task', subtask: false, hierarchyLevel: 0 },
  { id: '10002', name: 'Bug', subtask: false, hierarchyLevel: 0 },
  { id: '10003', name: 'Subtask', subtask: true, hierarchyLevel: -1 },
];

/**
 * @param {Object} [options]
 * @param {string[]} [options.projects]     Space keys that exist.
 * @param {string[] | null} [options.assignable]  Account IDs that can be assigned (null = anyone).
 * @param {(call: { method: string, path: string, body: any }) => number | null} [options.fail]
 *        Return an HTTP status to make that call fail.
 * @param {Array<{ key: string, project: string, labels?: string[] }>} [options.existing]  Work items that already exist.
 */
export function createFakeJira({ projects = ['PAY', 'CHK', 'LED'], assignable = null, fail = () => null, existing = [] } = {}) {
  /** @type {Map<string, any>} */
  const issues = new Map();
  const counters = new Map();
  const links = [];
  const calls = [];

  for (const issue of existing) {
    issues.set(issue.key, { labels: [], ...issue });
    const number = Number(issue.key.split('-')[1]);
    counters.set(issue.project, Math.max(counters.get(issue.project) ?? 0, number));
  }

  const reply = (status, data) => ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => (data === undefined ? '' : JSON.stringify(data)),
  });

  async function request(path, init) {
    const body = init.body ? JSON.parse(init.body) : undefined;
    const call = { method: init.method, path, body };
    calls.push(call);

    const injected = fail(call);
    if (injected) return reply(injected, { errorMessages: [`injected ${injected}`], errors: {} });

    let match;
    if (init.method === 'GET' && (match = path.match(/^\/rest\/api\/3\/issue\/([^/?]+)\?fields=summary$/))) {
      const issue = issues.get(decodeURIComponent(match[1]));
      return issue ? reply(200, { key: issue.key, fields: { summary: issue.summary } }) : reply(404, { errorMessages: ['Issue does not exist or you do not have permission to see it.'], errors: {} });
    }

    if (init.method === 'POST' && path === '/rest/api/3/search/jql') {
      const label = body.jql.match(/^labels = "([^"]+)"/)?.[1];
      const found = [...issues.values()].filter((issue) => issue.labels.includes(label));
      return reply(200, { issues: found.slice(0, body.maxResults).map((issue) => ({ key: issue.key })) });
    }

    if (init.method === 'GET' && (match = path.match(/^\/rest\/api\/3\/issue\/createmeta\/([^/]+)\/issuetypes/))) {
      return projects.includes(decodeURIComponent(match[1]))
        ? reply(200, { issueTypes: ISSUE_TYPES, maxResults: 50, startAt: 0, total: ISSUE_TYPES.length })
        : reply(404, { errorMessages: ['No project could be found with key.'], errors: {} });
    }

    if (init.method === 'POST' && path === '/rest/api/3/issue') {
      const { fields } = body;
      if (!projects.includes(fields.project.key)) return reply(400, { errorMessages: [], errors: { project: 'valid project is required' } });
      if (fields.assignee && assignable && !assignable.includes(fields.assignee.id)) {
        return reply(400, { errorMessages: [], errors: { assignee: 'User cannot be assigned issues.' } });
      }
      const number = (counters.get(fields.project.key) ?? 0) + 1;
      counters.set(fields.project.key, number);
      const key = `${fields.project.key}-${number}`;
      issues.set(key, {
        key,
        project: fields.project.key,
        issueTypeId: fields.issuetype.id,
        summary: fields.summary,
        description: fields.description,
        labels: fields.labels ?? [],
        assignee: fields.assignee?.id ?? null,
      });
      return reply(201, { id: String(10000 + issues.size), key, self: `https://example.atlassian.net/rest/api/3/issue/${key}` });
    }

    if (init.method === 'POST' && path === '/rest/api/3/issueLink') {
      links.push({ type: body.type.name, from: body.inwardIssue.key, to: body.outwardIssue.key });
      return reply(201);
    }

    return reply(404, { errorMessages: [`fake Jira: no route for ${init.method} ${path}`], errors: {} });
  }

  return { request, issues, links, calls };
}
