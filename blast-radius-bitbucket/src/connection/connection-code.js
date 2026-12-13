// @ts-check
/**
 * Reading the "connection code" a Jira admin copies from the Blast Radius
 * admin page (Jira settings, then Apps, then Blast Radius, then Bitbucket connection).
 *
 * Why a code: each Jira site that installs Blast Radius has its own web
 * trigger address, and gets its own random signing secret. The code carries
 * both, so a Bitbucket workspace can be paired with exactly one Jira site
 * without anyone handling the two values separately.
 *
 * Format (must match blast-radius-jira/src/connection/connection.js):
 *
 *   "blast1." + base64url(JSON.stringify({ url, secret }))
 *
 * The code is a secret: anyone who has it can sign messages to that Jira site.
 * It is stored in Forge secret storage and never logged or shown again.
 */

export const CODE_PREFIX = 'blast1.';

/** Codes are about 200 characters; anything far longer is not one of ours. */
const MAX_CODE_LENGTH = 2000;

/**
 * Jira web trigger addresses (manifest urlFormat v2) live on this domain.
 * Only these hosts are accepted, and the manifest's egress allows only them,
 * so a pasted code can never send pull request data anywhere else.
 */
export const TRIGGER_HOST_SUFFIX = '.webtrigger.atlassian.app';

/** Secrets are 32 random bytes in base64url (43 characters). */
const SECRET_PATTERN = /^[A-Za-z0-9_-]{43,128}$/;

/**
 * @typedef {Object} JiraConnection
 * @property {string} url     The Jira app's web trigger URL.
 * @property {string} secret  The signing secret for that Jira site.
 */

/**
 * @param {unknown} text  What the admin pasted.
 * @returns {{ ok: true, connection: JiraConnection } | { ok: false, error: string }}
 */
export function parseConnectionCode(text) {
  // Copying from a page can add spaces or line breaks; they're never part of a code.
  const code = typeof text === 'string' ? text.replace(/\s+/g, '') : '';
  if (code === '') return failure('Paste the connection code from Jira first.');
  if (code.length > MAX_CODE_LENGTH || !code.startsWith(CODE_PREFIX)) {
    return failure(
      'That is not a Blast Radius connection code. In Jira, open Settings → Apps → Blast Radius → Bitbucket connection and create one.',
    );
  }

  let data;
  try {
    data = JSON.parse(Buffer.from(code.slice(CODE_PREFIX.length), 'base64url').toString('utf8'));
  } catch {
    return failure('The connection code is damaged. Copy the whole code again (it starts with "blast1.").');
  }
  if (data === null || typeof data !== 'object' || typeof data.url !== 'string' || typeof data.secret !== 'string') {
    return failure('The connection code is damaged. Copy the whole code again (it starts with "blast1.").');
  }
  if (!isTriggerUrl(data.url)) {
    return failure('The connection code does not point to a Blast Radius Jira app. Create a new code in Jira.');
  }
  if (!SECRET_PATTERN.test(data.secret)) {
    return failure('The connection code is damaged. Copy the whole code again (it starts with "blast1.").');
  }
  return { ok: true, connection: { url: data.url, secret: data.secret } };
}

/**
 * True for "https://<id>.webtrigger.atlassian.app/…" and nothing else
 * (no other scheme, port, user name or host).
 * @param {string} value
 */
export function isTriggerUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (
    url.protocol === 'https:' &&
    url.port === '' &&
    url.username === '' &&
    url.password === '' &&
    url.hostname.endsWith(TRIGGER_HOST_SUFFIX) &&
    url.hostname.length > TRIGGER_HOST_SUFFIX.length
  );
}

/** @param {string} error @returns {{ ok: false, error: string }} */
function failure(error) {
  return { ok: false, error };
}
