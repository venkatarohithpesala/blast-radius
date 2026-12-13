// @ts-check
/**
 * Finding breaking changes between two versions of an OpenAPI 3.x contract.
 *
 * "Breaking" means: a client that worked against the OLD contract can fail
 * against the NEW one, without the client changing anything.
 *
 * This file handles the operation level: which operations exist, their
 * parameters, request bodies, success responses and authentication.
 * The data shapes inside them are compared by ./compare-schemas.js.
 * Every kind of result is listed in ./breaking-change-kinds.js.
 *
 * Known limits (no false alarms, but these changes are missed):
 *   - oneOf / anyOf / not are not compared.
 *   - Only local $refs ("#/components/...") are followed, not other files.
 *   - Response headers and error responses (4xx/5xx/default) are not compared.
 * Renaming a path parameter ({id} to {paymentId}) is deliberately NOT reported,
 * because the URL clients call doesn't change.
 *
 * This module is pure: no I/O, no Forge. It is fully unit tested.
 */
import { BreakingChangeKind as Kind } from './breaking-change-kinds.js';
import { compareSchemas } from './compare-schemas.js';
import { HTTP_METHODS, resolveRef, isObject, asArray } from './openapi-utils.js';

/** @typedef {import('./compare-schemas.js').CompareContext} CompareContext */
/** @typedef {import('./breaking-change-kinds.js').BreakingChangeKindValue} BreakingChangeKindValue */

/**
 * @typedef {Object} BreakingChange
 * @property {string} method  HTTP method in upper case, e.g. "POST".
 * @property {string} path    Path as written in the OLD contract, e.g. "/refunds/{refundId}".
 * @property {BreakingChangeKindValue} kind  A stable code from breaking-change-kinds.js.
 * @property {string} detail  A short sentence a person can read on the pull request.
 * @property {string} subject What exactly changed, in a stable form that does not
 *                            depend on wording (e.g. "response:200|[].reason",
 *                            "parameter:query:limit"). Used to tell whether a
 *                            team's changes are still the same ones it acknowledged.
 */

/**
 * One operation, with everything needed to compare it.
 *
 * @typedef {Object} OperationInfo
 * @property {string} method                     e.g. "GET".
 * @property {string} path                       e.g. "/refunds/{refundId}".
 * @property {Record<string, any>} operation     The operation object ($ref resolved).
 * @property {Map<string, Record<string, any>>} parameters  Keyed by "in:name".
 * @property {unknown} security                  Effective security requirements.
 */

/**
 * Compare two OpenAPI 3.x documents and list every breaking change.
 *
 * @param {Record<string, any>} beforeSpec  The contract before the pull request.
 * @param {Record<string, any>} afterSpec   The contract after the pull request.
 * @returns {BreakingChange[]} Sorted by path, then method. Empty when nothing breaks.
 */
export function findBreakingChanges(beforeSpec, afterSpec) {
  /** @type {BreakingChange[]} */
  const changes = [];
  const afterOperations = collectOperations(afterSpec);

  for (const [key, before] of collectOperations(beforeSpec)) {
    /** @type {CompareContext} */
    const context = {
      beforeSpec,
      afterSpec,
      // Bound to this operation, so deeper code only passes kind + detail.
      report: (kind, detail, subject) => changes.push({ method: before.method, path: before.path, kind, detail, subject }),
    };

    const after = afterOperations.get(key);
    if (!after) {
      context.report(Kind.OPERATION_REMOVED, `${before.method} ${before.path} was removed`, 'operation');
      continue;
    }

    compareParameters(context, before, after);
    compareRequestBodies(context, before.operation.requestBody, after.operation.requestBody);
    compareResponses(context, before.operation.responses, after.operation.responses);
    if (!requiresAuth(before.security) && requiresAuth(after.security)) {
      context.report(Kind.SECURITY_ADDED, 'Authentication is now required for this operation', 'security');
    }
  }

  return sortAndDedupe(changes);
}

// ---------------------------------------------------------------------------
// Collecting operations
// ---------------------------------------------------------------------------

/**
 * Build a map of every operation in a document.
 * The key uses the path with parameter names blanked out ("/refunds/{}"),
 * so renaming {id} to {refundId} doesn't look like a removed operation.
 *
 * @param {Record<string, any>} spec
 * @returns {Map<string, OperationInfo>}
 */
function collectOperations(spec) {
  /** @type {Map<string, OperationInfo>} */
  const operations = new Map();
  const paths = isObject(spec?.paths) ? spec.paths : {};

  for (const [path, rawPathItem] of Object.entries(paths)) {
    const pathItem = resolveRef(spec, rawPathItem);
    if (!isObject(pathItem)) continue;

    for (const method of HTTP_METHODS) {
      const operation = resolveRef(spec, pathItem[method]);
      if (!isObject(operation)) continue;

      // Parameters can be declared on the path (shared) and on the operation (overrides).
      /** @type {Map<string, Record<string, any>>} */
      const parameters = new Map();
      for (const raw of [...asArray(pathItem.parameters), ...asArray(operation.parameters)]) {
        const parameter = resolveRef(spec, raw);
        if (!isObject(parameter) || typeof parameter.name !== 'string') continue;
        parameters.set(parameterKey(parameter), parameter);
      }

      operations.set(`${method.toUpperCase()} ${normalisePath(path)}`, {
        method: method.toUpperCase(),
        path,
        operation,
        parameters,
        // An operation's own `security` overrides the document-wide one.
        security: operation.security ?? spec.security,
      });
    }
  }
  return operations;
}

// ---------------------------------------------------------------------------
// Comparing the parts of an operation
// ---------------------------------------------------------------------------

/**
 * @param {CompareContext} context
 * @param {OperationInfo} before
 * @param {OperationInfo} after
 */
function compareParameters(context, before, after) {
  for (const [key, afterParameter] of after.parameters) {
    const beforeParameter = before.parameters.get(key);
    const label = `${capitalise(afterParameter.in)} parameter "${afterParameter.name}"`;

    if (!beforeParameter) {
      // Path parameters are part of the URL itself, so only report the others.
      if (afterParameter.required === true && afterParameter.in !== 'path') {
        context.report(Kind.REQUIRED_PARAMETER_ADDED, `${label} was added and is required`, `parameter:${key}`);
      }
      continue;
    }

    if (afterParameter.required === true && beforeParameter.required !== true) {
      context.report(Kind.PARAMETER_BECAME_REQUIRED, `${label} is now required`, `parameter:${key}`);
    }
    compareSchemas(context, beforeParameter.schema, afterParameter.schema, {
      direction: 'request',
      where: label,
      scope: `parameter:${key}`,
    });
  }
}

/**
 * @param {CompareContext} context
 * @param {unknown} rawBefore
 * @param {unknown} rawAfter
 */
function compareRequestBodies(context, rawBefore, rawAfter) {
  const before = resolveRef(context.beforeSpec, rawBefore);
  const after = resolveRef(context.afterSpec, rawAfter);
  if (!isObject(after)) return; // Body removed or never existed: clients aren't affected.

  if (after.required === true && before?.required !== true) {
    context.report(Kind.REQUEST_BODY_BECAME_REQUIRED, 'A request body is now required', 'request-body');
  }
  if (!isObject(before)) return;

  const afterContent = isObject(after.content) ? after.content : {};
  for (const [mediaType, beforeMedia] of Object.entries(isObject(before.content) ? before.content : {})) {
    const afterMedia = afterContent[mediaType];
    if (!afterMedia) {
      context.report(Kind.REQUEST_MEDIA_TYPE_REMOVED, `Request body no longer accepts ${mediaType}`, `request-body|${mediaType}`);
      continue;
    }
    compareSchemas(context, beforeMedia?.schema, afterMedia?.schema, {
      direction: 'request',
      where: 'Request body',
      scope: 'request-body',
    });
  }
}

/**
 * @param {CompareContext} context
 * @param {unknown} beforeResponses
 * @param {unknown} afterResponses
 */
function compareResponses(context, beforeResponses, afterResponses) {
  const afterAll = isObject(afterResponses) ? afterResponses : {};

  for (const [status, rawBeforeResponse] of Object.entries(isObject(beforeResponses) ? beforeResponses : {})) {
    // Clients build their main logic on success responses, so we compare those.
    if (!isSuccessStatus(status)) continue;

    const afterResponse = resolveRef(context.afterSpec, afterAll[status]);
    if (!isObject(afterResponse)) {
      context.report(Kind.RESPONSE_REMOVED, `Success response ${status} was removed`, `response:${status}`);
      continue;
    }

    const beforeResponse = resolveRef(context.beforeSpec, rawBeforeResponse);
    const afterContent = isObject(afterResponse.content) ? afterResponse.content : {};

    for (const [mediaType, beforeMedia] of Object.entries(isObject(beforeResponse?.content) ? beforeResponse.content : {})) {
      const afterMedia = afterContent[mediaType];
      if (!afterMedia) {
        context.report(Kind.RESPONSE_MEDIA_TYPE_REMOVED, `Response ${status} no longer returns ${mediaType}`, `response:${status}|${mediaType}`);
        continue;
      }
      compareSchemas(context, beforeMedia?.schema, afterMedia?.schema, {
        direction: 'response',
        where: `Response ${status}`,
        scope: `response:${status}`,
      });
    }
  }
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

/**
 * "/refunds/{refundId}" to "/refunds/{}" so renamed path parameters still match.
 * @param {string} path
 */
function normalisePath(path) {
  return path.replace(/\{[^}]*\}/g, '{}');
}

/**
 * Header names are case-insensitive in HTTP; other parameter names are not.
 * @param {Record<string, any>} parameter
 */
function parameterKey(parameter) {
  const name = parameter.in === 'header' ? parameter.name.toLowerCase() : parameter.name;
  return `${parameter.in}:${name}`;
}

/**
 * "200", "201", "2XX" (any case) count as success; "default" and errors don't.
 * @param {string} status
 */
function isSuccessStatus(status) {
  return /^2(\d\d|xx)$/i.test(status);
}

/**
 * Does a security requirement list force clients to authenticate?
 * Missing or empty means no auth; a `{}` entry means auth is optional.
 * @param {unknown} security
 */
function requiresAuth(security) {
  if (!Array.isArray(security) || security.length === 0) return false;
  return !security.some((requirement) => isObject(requirement) && Object.keys(requirement).length === 0);
}

/** @param {unknown} text */
function capitalise(text) {
  return typeof text === 'string' && text.length > 0 ? text[0].toUpperCase() + text.slice(1) : 'Unknown';
}

/**
 * Remove exact duplicates and sort by path, then by HTTP method order.
 * @param {BreakingChange[]} changes
 */
function sortAndDedupe(changes) {
  const seen = new Set();
  const methodOrder = (/** @type {string} */ method) => HTTP_METHODS.indexOf(method.toLowerCase());
  return changes
    .filter((change) => {
      const key = `${change.method}|${change.path}|${change.kind}|${change.subject}|${change.detail}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => a.path.localeCompare(b.path) || methodOrder(a.method) - methodOrder(b.method));
}
