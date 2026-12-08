/**
 * An in-memory stand-in for the Bitbucket Cloud REST API, for tests.
 *
 * It answers the same paths the real client calls, so tests exercise the real
 * createBitbucketClient() end to end, just without the network.
 */

export const WORKSPACE = '{7bff2d2a-4f70-4b0f-b663-f034cef63341}';
export const REPOSITORY = '{e6c572ff-d533-4e21-a645-1d582cccff70}';

/**
 * @param {Object} options
 * @param {Record<string, Record<string, string>>} options.commits  commit → { path: content }
 * @param {string} [options.source]       PR branch head commit.
 * @param {string} [options.destination]  Target branch head commit.
 * @param {string} [options.mergeBase]
 * @param {Array<{status: string, old?: string, new?: string}>} [options.diffstat]
 * @param {number} [options.pageSize]     Changed files per diffstat page.
 * @param {Record<string, number>} [options.failures]  path fragment → HTTP status to return.
 */
export function createFakeBitbucket({
  commits,
  source = 'head111',
  destination = 'main222',
  mergeBase = 'base000',
  diffstat = [],
  pageSize = 500,
  failures = {},
}) {
  /** Every path requested, in order, so tests can check what was called. */
  const calls = [];
  /** Code Insights reports by "commit/reportId": { report, annotations }. */
  const reports = new Map();
  /** Every PUT/POST/DELETE, in order: "METHOD path". */
  const writes = [];

  const reply = (status, body) => ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  });

  async function request(path, init = {}) {
    calls.push(path);
    const method = init.method ?? 'GET';
    if (method !== 'GET') writes.push(`${method} ${path}`);
    for (const [fragment, status] of Object.entries(failures)) {
      if (path.includes(fragment)) return reply(status, { error: { message: 'fake failure' } });
    }

    const [pathname, query = ''] = path.split('?');
    const prefix = `/2.0/repositories/${encodeURIComponent(WORKSPACE)}/${encodeURIComponent(REPOSITORY)}`;
    if (!pathname.startsWith(prefix)) return reply(404, { error: 'unknown repository' });
    const rest = pathname.slice(prefix.length);

    let match;
    if ((match = rest.match(/^\/commit\/([^/]+)\/reports\/([^/]+)(\/annotations)?$/))) {
      const key = `${decodeURIComponent(match[1])}/${decodeURIComponent(match[2])}`;
      if (match[3]) {
        if (method !== 'POST' || !reports.has(key)) return reply(404, { error: 'no such report' });
        const batch = JSON.parse(init.body);
        if (!Array.isArray(batch) || batch.length > 100) return reply(400, { error: 'bad annotations' });
        reports.get(key).annotations.push(...batch);
        return reply(200, batch);
      }
      if (method === 'DELETE') return reports.delete(key) ? reply(204, '') : reply(404, { error: 'no such report' });
      if (method === 'PUT') {
        const report = JSON.parse(init.body);
        reports.set(key, { report, annotations: [] });
        return reply(200, report);
      }
    }
    if ((match = rest.match(/^\/pullrequests\/(\d+)$/))) {
      return reply(200, {
        id: Number(match[1]),
        title: 'Remove refund reason',
        source: { commit: { hash: source }, branch: { name: 'remove-refund-reason' } },
        destination: {
          commit: { hash: destination },
          branch: { name: 'main' },
          repository: { full_name: 'vr-codegeist/payments-api', uuid: REPOSITORY },
        },
      });
    }
    if ((match = rest.match(/^\/merge-base\/([^/]+)$/))) {
      return reply(200, { hash: mergeBase });
    }
    if ((match = rest.match(/^\/diffstat\/([^/]+)$/))) {
      const page = Number(new URLSearchParams(query).get('page') ?? '1');
      const values = diffstat
        .slice((page - 1) * pageSize, page * pageSize)
        .map((entry) => ({
          status: entry.status,
          old: entry.old ? { path: entry.old } : null,
          new: entry.new ? { path: entry.new } : null,
        }));
      const hasMore = page * pageSize < diffstat.length;
      return reply(200, {
        values,
        ...(hasMore ? { next: `https://api.bitbucket.org${pathname}?page=${page + 1}` } : {}),
      });
    }
    if ((match = rest.match(/^\/src\/([^/]+)\/(.+)$/))) {
      const commit = decodeURIComponent(match[1]);
      const filePath = match[2].split('/').map(decodeURIComponent).join('/');
      const content = commits[commit]?.[filePath];
      return content === undefined ? reply(404, { error: 'not found' }) : reply(200, content);
    }
    return reply(404, { error: 'unknown path' });
  }

  return { request, calls, reports, writes };
}
