// @ts-check
/**
 * Comparing two JSON Schemas (the "shape" of request or response data).
 *
 * The same change can be safe in one direction and breaking in the other:
 *   - REQUEST data is sent BY the client, so the server must not start
 *     demanding more (new required field, removed enum value, narrower type,
 *     tighter limit).
 *   - RESPONSE data is read BY the client, so the server must not start giving
 *     less or something unexpected (removed field, field that may be missing,
 *     new type, new enum value).
 *
 * Known limit: oneOf / anyOf / not are not compared. That avoids false alarms,
 * but changes inside them are missed. Listed in the README's limitations.
 */
import { BreakingChangeKind as Kind } from './breaking-change-kinds.js';
import { resolveRef, isObject, asArray, isNumber } from './openapi-utils.js';

/** Stop following deeply nested or self-referencing schemas past this depth. */
const MAX_SCHEMA_DEPTH = 20;

/**
 * What the comparison functions need to know about the current operation.
 *
 * @typedef {Object} CompareContext
 * @property {Record<string, any>} beforeSpec  The whole old document (for $refs).
 * @property {Record<string, any>} afterSpec   The whole new document (for $refs).
 * @property {(kind: import('./breaking-change-kinds.js').BreakingChangeKindValue, detail: string, subject: string) => void} report
 *           Records one breaking change for the current operation. `detail` is
 *           the sentence for people; `subject` says WHAT changed in a stable,
 *           wording-free form (e.g. "response:200|[].reason"), so rewording a
 *           message never looks like a different change.
 */

/**
 * Where in the data we are.
 *
 * @typedef {Object} SchemaPosition
 * @property {'request'|'response'} direction  Who sends this data.
 * @property {string} where       Human label of the top level, e.g. "Response 200".
 * @property {string} scope       Stable id of the top level, e.g. "response:200".
 * @property {string} [field]     Field path inside it, e.g. "data[].reason".
 * @property {number} [depth]     How deep we are (protects against huge schemas).
 * @property {Array<[object, object]>} [stack]  Schema pairs being compared (protects against loops).
 */

/**
 * A schema prepared for comparison.
 *
 * @typedef {Object} NormalisedSchema
 * @property {Record<string, any>} schema  $refs followed and allOf merged.
 * @property {string[] | null} types       e.g. ["string"] or ["integer", "null"]; null = any type.
 * @property {object} source               The original object, used to detect loops.
 */

/**
 * Compare two schemas and report breaking differences, walking into object
 * properties, array items and map values.
 *
 * @param {CompareContext} context
 * @param {unknown} rawBefore
 * @param {unknown} rawAfter
 * @param {SchemaPosition} position
 */
export function compareSchemas(context, rawBefore, rawAfter, position) {
  const before = normaliseSchema(context.beforeSpec, rawBefore);
  const after = normaliseSchema(context.afterSpec, rawAfter);
  if (!before || !after) return;

  const depth = position.depth ?? 0;
  const stack = position.stack ?? [];
  if (depth > MAX_SCHEMA_DEPTH) return;
  // A schema that refers to itself (e.g. a tree node) would otherwise loop forever.
  if (stack.some(([b, a]) => b === before.source && a === after.source)) return;
  /** @type {SchemaPosition} */
  const deeper = { ...position, depth: depth + 1, stack: [...stack, [before.source, after.source]] };

  const { direction } = position;
  const label = position.field ? fieldLabel(position.where, position.field) : position.where;
  const subject = `${position.scope}|${position.field ?? ''}`;

  // 1. Type. If the type changed incompatibly, nothing deeper is worth comparing.
  if (isTypeChangeBreaking(before.types, after.types, direction)) {
    context.report(
      Kind.TYPE_CHANGED,
      `${label} changed type from ${describeTypes(before.types)} to ${describeTypes(after.types)}`,
      subject,
    );
    return;
  }

  // 2. Allowed values (enum).
  compareEnums(context, before.schema, after.schema, direction, label, subject);

  // 3. Limits such as maxLength or minimum. Only matter for data the client sends.
  if (direction === 'request') {
    const tightened = findTightenedConstraints(before.schema, after.schema);
    if (tightened.length > 0) {
      context.report(Kind.CONSTRAINT_TIGHTENED, `${label} has stricter rules: ${tightened.join(', ')}`, `${subject}|${tightened.join(',')}`);
    }
  }

  // 4. Object properties.
  compareProperties(context, before.schema, after.schema, deeper);

  // 5. Array items.
  if (before.schema.items !== undefined && after.schema.items !== undefined) {
    compareSchemas(context, before.schema.items, after.schema.items, {
      ...deeper,
      field: joinField(position.field, '[]'),
    });
  }

  // 6. Map values (additionalProperties written as a schema).
  if (isObject(before.schema.additionalProperties) && isObject(after.schema.additionalProperties)) {
    compareSchemas(context, before.schema.additionalProperties, after.schema.additionalProperties, {
      ...deeper,
      field: joinField(position.field, '*'),
    });
  }
}

// ---------------------------------------------------------------------------
// Properties, enums and limits
// ---------------------------------------------------------------------------

/**
 * @param {CompareContext} context
 * @param {Record<string, any>} before
 * @param {Record<string, any>} after
 * @param {SchemaPosition} position
 */
function compareProperties(context, before, after, position) {
  const beforeProperties = isObject(before.properties) ? before.properties : {};
  const afterProperties = isObject(after.properties) ? after.properties : {};
  const beforeRequired = new Set(asArray(before.required));
  const afterRequired = new Set(asArray(after.required));
  const { direction } = position;

  /** @param {string} name */
  const describe = (name) => {
    const field = joinField(position.field, name);
    return { field, text: fieldLabel(position.where, field), subject: `${position.scope}|${field}` };
  };

  for (const [name, rawBeforeProperty] of Object.entries(beforeProperties)) {
    const { field, text, subject } = describe(name);
    const beforeProperty = resolveRef(context.beforeSpec, rawBeforeProperty);

    // Fields that only travel the other way don't count here
    // (readOnly = only in responses, writeOnly = only in requests).
    if (direction === 'request' && beforeProperty?.readOnly === true) continue;
    if (direction === 'response' && beforeProperty?.writeOnly === true) continue;

    if (!Object.prototype.hasOwnProperty.call(afterProperties, name)) {
      if (direction === 'response') {
        context.report(Kind.RESPONSE_PROPERTY_REMOVED, `${text} was removed`, subject);
      } else if (after.additionalProperties === false) {
        // Clients still sending the old field will now be rejected.
        context.report(Kind.REQUEST_PROPERTY_REMOVED, `${text} was removed and is now rejected`, subject);
      }
      continue;
    }

    if (direction === 'response' && beforeRequired.has(name) && !afterRequired.has(name)) {
      context.report(Kind.RESPONSE_PROPERTY_BECAME_OPTIONAL, `${text} may now be missing`, subject);
    }
    if (direction === 'request' && !beforeRequired.has(name) && afterRequired.has(name)) {
      context.report(Kind.PROPERTY_BECAME_REQUIRED, `${text} is now required`, subject);
    }

    compareSchemas(context, rawBeforeProperty, afterProperties[name], { ...position, field });
  }

  // Brand-new fields only matter if clients must now send them.
  if (direction === 'request') {
    for (const [name, rawAfterProperty] of Object.entries(afterProperties)) {
      if (Object.prototype.hasOwnProperty.call(beforeProperties, name) || !afterRequired.has(name)) continue;
      if (resolveRef(context.afterSpec, rawAfterProperty)?.readOnly === true) continue;
      const added = describe(name);
      context.report(Kind.REQUIRED_PROPERTY_ADDED, `${added.text} was added and is required`, added.subject);
    }
  }
}

/**
 * @param {CompareContext} context
 * @param {Record<string, any>} before
 * @param {Record<string, any>} after
 * @param {'request'|'response'} direction
 * @param {string} label
 * @param {string} subject
 */
function compareEnums(context, before, after, direction, label, subject) {
  const beforeValues = Array.isArray(before.enum) ? before.enum : null;
  const afterValues = Array.isArray(after.enum) ? after.enum : null;

  if (direction === 'request') {
    if (!afterValues) return; // No restriction now: anything is accepted.
    if (!beforeValues) {
      context.report(Kind.CONSTRAINT_TIGHTENED, `${label} now only accepts: ${formatValues(afterValues)}`, `${subject}|enum=${JSON.stringify(afterValues)}`);
      return;
    }
    const removed = difference(beforeValues, afterValues);
    if (removed.length > 0) {
      context.report(Kind.ENUM_VALUE_REMOVED, `${label} no longer accepts: ${formatValues(removed)}`, `${subject}|${JSON.stringify(removed)}`);
    }
    return;
  }

  if (!beforeValues || !afterValues) return;
  const added = difference(afterValues, beforeValues);
  if (added.length > 0) {
    context.report(Kind.ENUM_VALUE_ADDED, `${label} can now return: ${formatValues(added)}`, `${subject}|${JSON.stringify(added)}`);
  }
}

/**
 * List the request limits that got stricter.
 * @param {Record<string, any>} before
 * @param {Record<string, any>} after
 * @returns {string[]} e.g. ["maxLength 255 → 100"]
 */
function findTightenedConstraints(before, after) {
  /** @type {string[]} */
  const tightened = [];
  /** @param {string} name */
  const describe = (name) => `${name} ${isNumber(before[name]) ? before[name] : 'none'} → ${after[name]}`;

  // For "max" limits a smaller number is stricter; for "min" limits a bigger one is.
  for (const name of ['maxLength', 'maximum', 'maxItems', 'maxProperties', 'exclusiveMaximum']) {
    if (isNumber(after[name]) && (!isNumber(before[name]) || after[name] < before[name])) {
      tightened.push(describe(name));
    }
  }
  for (const name of ['minLength', 'minimum', 'minItems', 'minProperties', 'exclusiveMinimum']) {
    if (isNumber(after[name]) && (!isNumber(before[name]) || after[name] > before[name])) {
      tightened.push(describe(name));
    }
  }
  // OpenAPI 3.0 writes exclusive limits as booleans; turning one on is stricter.
  for (const name of ['exclusiveMaximum', 'exclusiveMinimum']) {
    if (after[name] === true && before[name] !== true) tightened.push(`${name} turned on`);
  }
  if (typeof after.pattern === 'string' && after.pattern !== before.pattern) {
    tightened.push(before.pattern ? 'pattern changed' : 'pattern added');
  }
  return tightened;
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/**
 * Is a change from `before` types to `after` types breaking?
 *
 * @param {string[] | null} before
 * @param {string[] | null} after
 * @param {'request'|'response'} direction
 */
function isTypeChangeBreaking(before, after, direction) {
  // No declared type means "anything", so we can't judge a change.
  if (!before || !after) return false;

  // Request: every value a client could send before must still be accepted.
  // Response: every value the server may return now must have been possible before.
  const [mustBeCovered, coveringSet] = direction === 'request' ? [before, after] : [after, before];
  return mustBeCovered.some((type) => !typeIsCovered(type, coveringSet));
}

/**
 * "integer" values are also valid "number" values.
 * @param {string} type
 * @param {string[]} set
 */
function typeIsCovered(type, set) {
  return set.includes(type) || (type === 'integer' && set.includes('number'));
}

/** @param {string[] | null} types */
function describeTypes(types) {
  if (!types) return 'any';
  const nonNull = types.filter((type) => type !== 'null');
  const text = nonNull.join(' or ') || 'null';
  return types.includes('null') && nonNull.length > 0 ? `nullable ${text}` : text;
}

// ---------------------------------------------------------------------------
// Preparing schemas
// ---------------------------------------------------------------------------

/**
 * Prepare a schema for comparison:
 *   - follow $refs,
 *   - merge `allOf` parts into one schema,
 *   - read its type(s), treating OpenAPI 3.0 `nullable: true` as an extra "null" type.
 *
 * @param {Record<string, any>} spec
 * @param {unknown} rawSchema
 * @returns {NormalisedSchema | null}
 */
function normaliseSchema(spec, rawSchema) {
  const source = resolveRef(spec, rawSchema);
  if (!isObject(source)) return null;

  const schema = Array.isArray(source.allOf) ? mergeAllOf(spec, source) : source;

  /** @type {string[] | null} */
  let types = null;
  if (typeof schema.type === 'string') types = [schema.type];
  else if (Array.isArray(schema.type)) types = schema.type.filter((t) => typeof t === 'string');
  if (types && schema.nullable === true && !types.includes('null')) types = [...types, 'null'];

  return { schema, types: types && types.length > 0 ? types : null, source };
}

/**
 * Merge `allOf: [A, B, ...]` into one schema: properties and required lists
 * are combined; other keywords from later parts win.
 *
 * @param {Record<string, any>} spec
 * @param {Record<string, any>} schema
 * @param {number} [depth]
 * @returns {Record<string, any>}
 */
function mergeAllOf(spec, schema, depth = 0) {
  const { allOf, ...rest } = schema;
  /** @type {Record<string, any>} */
  const merged = { properties: {}, required: [] };

  for (const rawPart of [...asArray(allOf), rest]) {
    let part = resolveRef(spec, rawPart);
    if (!isObject(part)) continue;
    if (Array.isArray(part.allOf) && depth < MAX_SCHEMA_DEPTH) part = mergeAllOf(spec, part, depth + 1);

    Object.assign(merged.properties, isObject(part.properties) ? part.properties : {});
    merged.required.push(...asArray(part.required));
    for (const [key, value] of Object.entries(part)) {
      if (key !== 'properties' && key !== 'required') merged[key] = value;
    }
  }
  merged.required = [...new Set(merged.required)];
  return merged;
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

/**
 * How a field is named in messages. When a response body is itself a list,
 * its fields have paths like "[].reason"; people read "field "reason" in each
 * list item" more easily. Other paths ("data[].reason") stay as they are.
 * @param {string} where  e.g. "Response 200"
 * @param {string} field  e.g. "[].reason"
 */
function fieldLabel(where, field) {
  if (field === '[]') return `${where}: each list item`;
  if (field.startsWith('[].')) return `${where}: field "${field.slice(3)}" in each list item`;
  return `${where}: field "${field}"`;
}

/**
 * Build a readable field path: "data" + "[]" to "data[]", "data[]" + "reason" to "data[].reason".
 * @param {string | undefined} parent
 * @param {string} child
 */
function joinField(parent, child) {
  if (!parent) return child;
  return child === '[]' ? `${parent}[]` : `${parent}.${child}`;
}

/**
 * Values in `values` that are not in `others` (compared by JSON value).
 * @param {unknown[]} values
 * @param {unknown[]} others
 */
function difference(values, others) {
  const otherKeys = new Set(others.map((value) => JSON.stringify(value)));
  return values.filter((value) => !otherKeys.has(JSON.stringify(value)));
}

/** @param {unknown[]} values */
function formatValues(values) {
  return values.map((value) => JSON.stringify(value)).join(', ');
}
