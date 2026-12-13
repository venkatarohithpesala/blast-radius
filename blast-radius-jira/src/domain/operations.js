// @ts-check
/**
 * API operations, such as "POST /refunds" or "GET /refunds/{refundId}".
 *
 * The same operation can be written in slightly different ways by different
 * people ("get /refunds/{id}" vs "GET /refunds/{refundId}/"). Everything that
 * compares operations goes through `operationKey`, so those still match.
 */

export const HTTP_METHODS = Object.freeze(['GET', 'PUT', 'POST', 'DELETE', 'OPTIONS', 'HEAD', 'PATCH', 'TRACE']);

/** Longest path we accept, to keep stored data and messages bounded. */
const MAX_PATH_LENGTH = 300;

/**
 * @typedef {{ method: string, path: string }} Operation
 */

/**
 * Parse "POST /refunds" into { method: "POST", path: "/refunds" }.
 *
 * @param {unknown} text
 * @returns {Operation | null}  null if it isn't a valid operation.
 */
export function parseOperation(text) {
  if (typeof text !== 'string') return null;
  const match = text.trim().match(/^([A-Za-z]+)\s+(\/\S*)$/);
  if (!match) return null;
  return toOperation(match[1], match[2]);
}

/**
 * Validate and tidy a method + path pair.
 *
 * @param {unknown} method
 * @param {unknown} path
 * @returns {Operation | null}
 */
export function toOperation(method, path) {
  if (typeof method !== 'string' || typeof path !== 'string') return null;
  const upperMethod = method.toUpperCase();
  if (!HTTP_METHODS.includes(upperMethod)) return null;
  if (!path.startsWith('/') || path.length > MAX_PATH_LENGTH || /\s/.test(path)) return null;
  return { method: upperMethod, path };
}

/**
 * A comparison key: upper-case method, path parameters blanked out and no
 * trailing slash. "get /refunds/{id}/" and "GET /refunds/{refundId}" to "GET /refunds/{}".
 *
 * @param {Operation} operation
 */
export function operationKey(operation) {
  const path = operation.path.replace(/\{[^}]*\}/g, '{}').replace(/(.)\/+$/, '$1');
  return `${operation.method.toUpperCase()} ${path}`;
}

/**
 * "POST /refunds"
 * @param {Operation} operation
 */
export function formatOperation(operation) {
  return `${operation.method} ${operation.path}`;
}
