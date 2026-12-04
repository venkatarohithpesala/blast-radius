// @ts-check
/**
 * Finding a Jira work item key (like "PAY-12") in a PR title or branch name.
 *
 * Teams that use Bitbucket with Jira usually name branches "PAY-12-remove-reason"
 * or titles "PAY-12: Simplify refunds". If found, that work item becomes the
 * provider work item for the change (decision 3, 4 Dec).
 *
 * Only UPPER-CASE keys count, the same rule Jira's own Bitbucket integration
 * uses; this avoids false matches like "utf-8".
 */

/** A key not glued to other letters/digits: "PAY-12" in "feature/PAY-12-x", not in "XPAY-12". */
const KEY_PATTERN = /(?<![A-Za-z0-9])([A-Z][A-Z0-9_]{1,9}-[1-9][0-9]{0,8})(?![0-9])/g;

/**
 * Return the first key found in `texts`.
 * When `providerProject` is given, only keys from that Jira space count:
 * "CHK-5" in a Payments PR title is not the Payments team's work item.
 *
 * @param {string[]} texts                 e.g. [title, branch], in priority order.
 * @param {string | null} providerProject  e.g. "PAY".
 * @returns {string | null}
 */
export function findIssueKey(texts, providerProject) {
  for (const text of texts) {
    if (typeof text !== 'string') continue;
    for (const match of text.matchAll(KEY_PATTERN)) {
      const key = match[1];
      if (!providerProject || key.startsWith(`${providerProject}-`)) return key;
    }
  }
  return null;
}
