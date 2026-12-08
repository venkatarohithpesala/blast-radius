// @ts-check
/**
 * Where each operation starts in a contract file, so the PR report can put its
 * warning on the right line of openapi.yaml.
 *
 * Example: for
 *
 *   paths:
 *     /refunds/{refundId}:      ← line 162
 *       get:                    ← line 163
 *
 * the result has "GET /refunds/{}" → 163 and "* /refunds/{}" → 162 (the path
 * itself, used when the operation is gone from this version of the file).
 *
 * Keys use the same normalised form as the breaking-change finder: path
 * parameter names are dropped ("{refundId}" → "{}"), so a renamed parameter
 * still finds its line. JSON files work too (JSON is valid YAML).
 *
 * Never throws: a file it can't read simply has no known lines (the report
 * then shows the warning at the top of the file instead).
 */
import { parseDocument, LineCounter, isMap, isScalar } from 'yaml';

import { HTTP_METHODS } from '../contract/openapi-utils.js';

/** @typedef {Record<string, number>} OperationLines */

/**
 * @param {string | null | undefined} text  The raw contract file.
 * @returns {OperationLines}
 */
export function findOperationLines(text) {
  /** @type {OperationLines} */
  const lines = {};
  if (typeof text !== 'string' || text.length === 0) return lines;
  try {
    const lineCounter = new LineCounter();
    const document = parseDocument(text, { lineCounter, uniqueKeys: false });
    const paths = document.get('paths', true);
    if (!isMap(paths)) return lines;

    /** @param {unknown} node */
    const lineOf = (node) => {
      const range = /** @type {{ range?: [number, number, number] }} */ (node).range;
      return range ? lineCounter.linePos(range[0]).line : 0;
    };

    for (const pathEntry of paths.items) {
      if (!isScalar(pathEntry.key) || typeof pathEntry.key.value !== 'string') continue;
      const path = operationPath(pathEntry.key.value);
      lines[`* ${path}`] = lineOf(pathEntry.key);
      if (!isMap(pathEntry.value)) continue;

      for (const methodEntry of pathEntry.value.items) {
        if (!isScalar(methodEntry.key) || typeof methodEntry.key.value !== 'string') continue;
        const method = methodEntry.key.value.toLowerCase();
        if (HTTP_METHODS.includes(method)) lines[`${method.toUpperCase()} ${path}`] = lineOf(methodEntry.key);
      }
    }
  } catch {
    // Unreadable file: no line numbers. The checker itself reports broken files.
  }
  return lines;
}

/**
 * The line of an operation, or of its path when the operation itself is not
 * in this version of the file. null when neither is found.
 * @param {OperationLines} lines
 * @param {string} method  e.g. "GET"
 * @param {string} path    e.g. "/refunds/{refundId}"
 * @returns {number | null}
 */
export function lineOfOperation(lines, method, path) {
  const normalised = operationPath(path);
  return lines[`${method.toUpperCase()} ${normalised}`] ?? lines[`* ${normalised}`] ?? null;
}

/**
 * "/refunds/{refundId}" → "/refunds/{}" (same rule as find-breaking-changes.js).
 * @param {string} path
 */
function operationPath(path) {
  return path.replace(/\{[^}]*\}/g, '{}');
}
