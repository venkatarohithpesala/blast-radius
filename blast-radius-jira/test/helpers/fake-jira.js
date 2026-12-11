/**
 * An in-memory stand-in for the few Jira REST endpoints Blast Radius calls.
 * It answers like Jira Cloud does (status codes, error body shape), records
 * every call, and can be told to fail specific calls.
 *
 *   const jira = createFakeJira({ assignable: [CHECKOUT_OWNER] });
 *   createJiraApi(jira.request)
 *
 * Work item ids are 10001, 10002, … in creation order.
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
 * @param {Array<{ key: string, project: string, labels?: string[], properties?: object }>} [options.existing]  Work items that already exist.
 * @param {boolean} [options.propertySearch]  false = JQL on issue properties fails with 400 (index not ready).
 */
export function createFakeJira({ projects = ['PAY', 'CHK', 'LED'], assignable = null, fail = () => null, existing = [], propertySearch = true } = {}) {
  /** Work items by key. @type {Map<string, any>} */
  const issues = new Map();
  const counters = new Map();
  const links = [];
  const calls = [];
  let nextId = 10001;

  const add = (issue) => {
    const stored = { labels: [], properties: {}, comments: [], ...issue, id: String(nextId++) };
    issues.set(stored.key, stored);
    return stored;
  };
  const byId = (id) => [...issues.values()].find((issue) => issue.id === id);

  for (const issue of existing) {
    add(issue);
    const number = Number(issue.key.split('-')[1]);
    counters.set(issue.project, Math.max(counters.get(issue.project) ?? 0, number));
  }

  const reply = (status, data) => ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => (data === undefined ? '' : JSON.stringify(data)),
  });
  const notFound = () => reply(404, { errorMessages: ['Issue does not exist or you do not have permission to see it.'], errors: {} });

  async function request(path, init) {
    const body = init.body ? JSON.parse(init.body) : undefined;
    const call = { method: init.method, path, body };
    calls.push(call);

    const injected = fail(call);
    if (injected) return reply(injected, { errorMessages: [`injected ${injected}`], errors: {} });

    let match;
    if (init.method === 'GET' && (match = path.match(/^\/rest\/api\/3\/issue\/([^/?]+)\?fields=summary$/))) {
      const issue = issues.get(decodeURIComponent(match[1]));
      return issue ? reply(200, { id: issue.id, key: issue.key, fields: { summary: issue.summary } }) : notFound();
    }

    if (init.method === 'POST' && path === '/rest/api/3/search/jql') {
      // The two searches Blast Radius makes:
      //   issue.property[KEY].ref = "X" OR labels = "X" ORDER BY created ASC
      //   labels = "X" ORDER BY created ASC
      const byProperty = body.jql.match(/^issue\.property\[([a-z0-9-]+)\]\.ref = "([^"]+)" OR labels = "([^"]+)"/);
      if (byProperty && !propertySearch) {
        return reply(400, { errorMessages: [`Field 'issue.property[${byProperty[1]}].ref' does not exist.`], errors: {} });
      }
      const label = byProperty ? byProperty[3] : body.jql.match(/^labels = "([^"]+)"/)?.[1];
      const found = [...issues.values()].filter(
        (issue) => issue.labels.includes(label) || (byProperty && issue.properties[byProperty[1]]?.ref === byProperty[2]),
      );
      return reply(200, { issues: found.slice(0, body.maxResults).map((issue) => ({ id: issue.id, key: issue.key })) });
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
      const issue = add({
        key: `${fields.project.key}-${number}`,
        project: fields.project.key,
        issueTypeId: fields.issuetype.id,
        summary: fields.summary,
        description: fields.description,
        labels: fields.labels ?? [],
        assignee: fields.assignee?.id ?? null,
        // Properties sent with the create request, like Jira stores them.
        properties: Object.fromEntries((body.properties ?? []).map((p) => [p.key, p.value])),
      });
      return reply(201, { id: issue.id, key: issue.key, self: `https://example.atlassian.net/rest/api/3/issue/${issue.id}` });
    }

    if (init.method === 'PUT' && (match = path.match(/^\/rest\/api\/3\/issue\/(\d+)\/properties\/([a-z0-9-]+)$/))) {
      const issue = byId(match[1]);
      if (!issue) return notFound();
      const isNew = !(match[2] in issue.properties);
      issue.properties[match[2]] = body;
      return reply(isNew ? 201 : 200);
    }

    if (init.method === 'POST' && (match = path.match(/^\/rest\/api\/3\/issue\/(\d+)\/comment$/))) {
      const issue = byId(match[1]);
      if (!issue) return notFound();
      issue.comments.push(body.body);
      return reply(201, { id: String(issue.comments.length) });
    }

    if (init.method === 'POST' && path === '/rest/api/3/issueLink') {
      links.push({ type: body.type.name, from: body.inwardIssue.key, to: body.outwardIssue.key });
      return reply(201);
    }

    return reply(404, { errorMessages: [`fake Jira: no route for ${init.method} ${path}`], errors: {} });
  }

  return { request, issues, links, calls, byId };
}
