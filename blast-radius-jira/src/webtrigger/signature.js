// @ts-check
/**
 * Verifying that a web trigger request really comes from our Bitbucket app.
 *
 * Forge web trigger URLs are public and unauthenticated, so this check is the
 * only thing standing between the internet and our data. Scheme (must match
 * blast-radius-bitbucket/src/jira/jira-client.js):
 *   x-blast-timestamp: unix seconds when the request was signed
 *   x-blast-signature: hex HMAC-SHA256 of "<timestamp>.<raw body>" with BLAST_SHARED_SECRET
 *
 * Requests older (or further in the future) than 5 minutes are rejected, so a
 * captured request can't be replayed later. Replays inside the window are
 * harmless: processing the same PR result twice gives the same outcome.
 */
import crypto from 'node:crypto';

export const MAX_AGE_SECONDS = 300;

/**
 * Read a header from a Forge web trigger event. Forge gives header values as
 * arrays and names in lower case, but we accept a plain string too.
 *
 * @param {any} event
 * @param {string} name  Lower-case header name.
 * @returns {string | undefined}
 */
export function getHeader(event, name) {
  const value = event?.headers?.[name];
  const first = Array.isArray(value) ? value[0] : value;
  return typeof first === 'string' ? first : undefined;
}

/**
 * @param {string} body
 * @param {string} timestamp
 * @param {string} secret
 */
export function sign(body, timestamp, secret) {
  return crypto.createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
}

/**
 * @param {Object} input
 * @param {string} input.body           Raw request body, exactly as received.
 * @param {string | undefined} input.timestamp
 * @param {string | undefined} input.signature
 * @param {string} input.secret
 * @param {number} input.nowSeconds
 * @returns {'ok' | 'stale_or_missing_timestamp' | 'bad_signature'}
 */
export function verifySignature({ body, timestamp, signature, secret, nowSeconds }) {
  if (!timestamp || !/^\d{1,12}$/.test(timestamp)) return 'stale_or_missing_timestamp';
  if (Math.abs(nowSeconds - Number(timestamp)) > MAX_AGE_SECONDS) return 'stale_or_missing_timestamp';

  if (!signature || !/^[0-9a-f]{64}$/i.test(signature)) return 'bad_signature';
  const expected = Buffer.from(sign(body, timestamp, secret), 'hex');
  const received = Buffer.from(signature, 'hex');
  // Constant-time comparison, so response timing can't reveal the signature.
  return expected.length === received.length && crypto.timingSafeEqual(expected, received) ? 'ok' : 'bad_signature';
}
