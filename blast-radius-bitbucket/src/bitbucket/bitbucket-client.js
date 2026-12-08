// @ts-check
/**
 * A small client for the few Bitbucket Cloud REST API calls Blast Radius needs.
 *
 * It does NOT import @forge/api itself. Instead it receives a `request`
 * function (in production: Forge's `api.asApp().requestBitbucket`). That keeps
 * this file unit-testable with a fake `request`.
 *
 * Scopes needed (declared in manifest.yml):
 *   read:pullrequest:bitbucket  → getPullRequest
 *   read:repository:bitbucket   → getMergeBase, listChangedFiles, getFileAt,
 *                                 and the Code Insights report calls (Bitbucket's
 *                                 API lists this scope for creating reports too)
 */

/** Bitbucket accepts at most 100 annotations per request (1000 per report). */
export const ANNOTATIONS_PER_REQUEST = 100;

/** Hard stop for paging through the changed-files list (500 files per page). */
const MAX_DIFFSTAT_PAGES = 20;

/**
 * Error for any Bitbucket API call that didn't succeed.
 * `status` is the HTTP status (0 when the reply was unusable).
 */
export class BitbucketApiError extends Error {
  /**
   * @param {number} status
   * @param {string} message
   */
  constructor(status, message) {
    super(message);
    this.name = 'BitbucketApiError';
    this.status = status;
  }
}

/**
 * The minimal shape of a fetch-style response that we rely on.
 * @typedef {{ ok: boolean, status: number, text(): Promise<string> }} ApiResponse
 */

/**
 * Sends a request to a Bitbucket API path such as "/2.0/repositories/...".
 * GET unless `method` says otherwise.
 * @typedef {(path: string, init?: { method?: string, headers?: Record<string, string>, body?: string }) => Promise<ApiResponse>} RequestFn
 */

/**
 * Identifies a repository. Bitbucket accepts UUIDs in braces, e.g. "{7bff2d2a-...}".
 * @typedef {{ workspace: string, repository: string }} RepoRef
 */

/**
 * @typedef {Object} PullRequestInfo
 * @property {number} id
 * @property {string} title
 * @property {string} sourceCommit       Latest commit on the PR branch.
 * @property {string} destinationCommit  Latest commit on the target branch (e.g. main).
 * @property {string} destinationBranch
 * @property {string} sourceBranch       e.g. "PAY-12-remove-refund-reason".
 * @property {string} repositoryName     "workspace/repo", e.g. "vr-codegeist/payments-api".
 *                                       The Jira app's registry identifies APIs by this name.
 */

/**
 * One changed file. `paths` holds the old and new path (two entries for a
 * rename, one otherwise). We deliberately don't trust which side is "old":
 * the caller works that out by fetching the file at each commit.
 * @typedef {{ status: string, paths: string[] }} ChangedFile
 */

/**
 * Create a client bound to a request function.
 *
 * @param {RequestFn} request
 */
export function createBitbucketClient(request) {
  /**
   * GET a JSON resource and parse it; throws BitbucketApiError on failure.
   * @param {string} path
   * @returns {Promise<any>}
   */
  async function getJson(path) {
    const response = await request(path, { headers: { Accept: 'application/json' } });
    const text = await response.text();
    if (!response.ok) {
      throw new BitbucketApiError(response.status, `Bitbucket returned ${response.status} for ${redact(path)}`);
    }
    try {
      return JSON.parse(text);
    } catch {
      throw new BitbucketApiError(0, `Bitbucket returned invalid JSON for ${redact(path)}`);
    }
  }

  /** @param {RepoRef} ref */
  const repoPath = (ref) => `/2.0/repositories/${segment(ref.workspace)}/${segment(ref.repository)}`;

  /**
   * Send a JSON body (PUT/POST) or a DELETE; throws BitbucketApiError on failure.
   * @param {'PUT'|'POST'|'DELETE'} method
   * @param {string} path
   * @param {unknown} [body]
   * @param {number[]} [alsoOk]  Extra statuses that count as success (e.g. 404 for DELETE).
   */
  async function send(method, path, body, alsoOk = []) {
    /** @type {Record<string, string>} */
    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await request(path, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    if (!response.ok && !alsoOk.includes(response.status)) {
      await response.text().catch(() => '');
      throw new BitbucketApiError(response.status, `Bitbucket returned ${response.status} for ${method} ${redact(path)}`);
    }
  }

  /**
   * @param {RepoRef} ref
   * @param {string} commit
   * @param {string} reportId
   */
  const reportPath = (ref, commit, reportId) => `${repoPath(ref)}/commit/${segment(commit)}/reports/${segment(reportId)}`;

  return {
    /**
     * Read a pull request's branches and commits.
     * @param {RepoRef} ref
     * @param {number} pullRequestId
     * @returns {Promise<PullRequestInfo>}
     */
    async getPullRequest(ref, pullRequestId) {
      const data = await getJson(`${repoPath(ref)}/pullrequests/${segment(String(pullRequestId))}`);
      const sourceCommit = data?.source?.commit?.hash;
      const destinationCommit = data?.destination?.commit?.hash;
      if (typeof sourceCommit !== 'string' || typeof destinationCommit !== 'string') {
        throw new BitbucketApiError(0, 'The pull request has no source or destination commit');
      }
      const repositoryName = data?.destination?.repository?.full_name;
      if (typeof repositoryName !== 'string' || !repositoryName.includes('/')) {
        throw new BitbucketApiError(0, 'The pull request has no repository name');
      }
      return {
        id: Number(data.id),
        title: typeof data.title === 'string' ? data.title : '',
        sourceCommit,
        destinationCommit,
        destinationBranch: data?.destination?.branch?.name ?? '',
        sourceBranch: data?.source?.branch?.name ?? '',
        repositoryName,
      };
    },

    /**
     * The commit where two lines of history split (the "merge base").
     * Comparing against it shows only what the PR branch changed.
     * @param {RepoRef} ref
     * @param {string} commitA
     * @param {string} commitB
     * @returns {Promise<string>}
     */
    async getMergeBase(ref, commitA, commitB) {
      const data = await getJson(`${repoPath(ref)}/merge-base/${segment(`${commitA}..${commitB}`)}`);
      if (typeof data?.hash !== 'string') {
        throw new BitbucketApiError(0, 'Bitbucket did not return a merge base commit');
      }
      return data.hash;
    },

    /**
     * Every file that differs between two commits, following pagination.
     * @param {RepoRef} ref
     * @param {string} commitA
     * @param {string} commitB
     * @returns {Promise<ChangedFile[]>}
     */
    async listChangedFiles(ref, commitA, commitB) {
      /** @type {ChangedFile[]} */
      const files = [];
      /** @type {string | null} */
      let path = `${repoPath(ref)}/diffstat/${segment(`${commitA}..${commitB}`)}`;

      for (let page = 0; path; page += 1) {
        if (page >= MAX_DIFFSTAT_PAGES) {
          throw new BitbucketApiError(0, `More than ${MAX_DIFFSTAT_PAGES} pages of changed files; PR is too large to check`);
        }
        const data = await getJson(path);
        for (const entry of Array.isArray(data?.values) ? data.values : []) {
          const paths = [entry?.old?.path, entry?.new?.path].filter(
            (value, index, all) => typeof value === 'string' && all.indexOf(value) === index,
          );
          if (paths.length > 0) files.push({ status: String(entry.status ?? 'modified'), paths });
        }
        path = typeof data?.next === 'string' ? toApiPath(data.next) : null;
      }
      return files;
    },

    /**
     * The raw text of a file at a commit, or null if it doesn't exist there.
     * @param {RepoRef} ref
     * @param {string} commit
     * @param {string} filePath  e.g. "api/openapi.yaml"
     * @returns {Promise<string | null>}
     */
    async getFileAt(ref, commit, filePath) {
      const encodedPath = filePath.split('/').map(segment).join('/');
      const path = `${repoPath(ref)}/src/${segment(commit)}/${encodedPath}`;
      const response = await request(path, { headers: { Accept: 'text/plain' } });
      if (response.status === 404) return null;
      const text = await response.text();
      if (!response.ok) {
        throw new BitbucketApiError(response.status, `Bitbucket returned ${response.status} for ${redact(path)}`);
      }
      return text;
    },

    // ---- Code Insights: the report shown in the pull request's "Reports" panel ----

    /**
     * Remove a report and all its annotations (nothing to remove is fine).
     * @param {RepoRef} ref
     * @param {string} commit
     * @param {string} reportId
     */
    async deleteReport(ref, commit, reportId) {
      await send('DELETE', reportPath(ref, commit, reportId), undefined, [404]);
    },

    /**
     * Create or replace a report on a commit.
     * @param {RepoRef} ref
     * @param {string} commit
     * @param {string} reportId
     * @param {Record<string, unknown>} report  See src/report/build-report.js.
     */
    async putReport(ref, commit, reportId, report) {
      await send('PUT', reportPath(ref, commit, reportId), report);
    },

    /**
     * Add annotations (findings on a file line) to a report, 100 per request.
     * @param {RepoRef} ref
     * @param {string} commit
     * @param {string} reportId
     * @param {Array<Record<string, unknown>>} annotations
     */
    async addAnnotations(ref, commit, reportId, annotations) {
      for (let start = 0; start < annotations.length; start += ANNOTATIONS_PER_REQUEST) {
        const batch = annotations.slice(start, start + ANNOTATIONS_PER_REQUEST);
        await send('POST', `${reportPath(ref, commit, reportId)}/annotations`, batch);
      }
    },
  };
}

/**
 * Encode one URL path segment. Everything we put in a path goes through this,
 * which is why it's safe for the caller to pass the result to
 * Forge's assumeTrustedRoute().
 * @param {string} value
 */
function segment(value) {
  return encodeURIComponent(value);
}

/**
 * Bitbucket's "next page" links are absolute URLs. Turn one into an API path,
 * refusing anything that isn't the Bitbucket API (so a bad reply can't make
 * us call somewhere else).
 * @param {string} url
 * @returns {string}
 */
export function toApiPath(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new BitbucketApiError(0, 'Bitbucket returned an invalid next-page link');
  }
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'api.bitbucket.org' || !parsed.pathname.startsWith('/2.0/')) {
    throw new BitbucketApiError(0, 'Bitbucket returned a next-page link to an unexpected address');
  }
  return `${parsed.pathname}${parsed.search}`;
}

/**
 * Keep error messages short: drop query strings, which can be long page tokens.
 * @param {string} path
 */
function redact(path) {
  return path.split('?')[0];
}
