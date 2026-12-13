// @ts-check
/**
 * Small helpers for walking OpenAPI documents safely.
 *
 * Contract files come from user repositories, so every helper here assumes
 * the input may be missing, the wrong type or deliberately odd, and never throws.
 */

/** The HTTP methods an OpenAPI path item can define, in a stable display order. */
export const HTTP_METHODS = Object.freeze(['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace']);

/** Stop following chains of $ref to $ref to ... after this many hops. */
const MAX_REF_HOPS = 50;

/**
 * Follow a local $ref such as "#/components/schemas/Refund" (repeatedly, if
 * it points to another $ref). Unknown, looping or external refs resolve to undefined.
 *
 * @param {unknown} spec  The whole OpenAPI document the ref belongs to.
 * @param {unknown} node  Any value; returned unchanged unless it is a {$ref} object.
 * @returns {any}
 */
export function resolveRef(spec, node) {
  /** @type {any} */
  let current = node;
  for (let hops = 0; isObject(current) && typeof current.$ref === 'string'; hops += 1) {
    if (hops >= MAX_REF_HOPS || !current.$ref.startsWith('#/')) return undefined;
    current = readJsonPointer(spec, current.$ref.slice(2));
  }
  return current;
}

/**
 * Read a value by JSON Pointer, e.g. "components/schemas/Refund".
 * Escapes follow RFC 6901: "~1" means "/" and "~0" means "~".
 *
 * @param {unknown} root
 * @param {string} pointer  Without the leading "#/".
 * @returns {unknown}
 */
function readJsonPointer(root, pointer) {
  /** @type {any} */
  let value = root;
  for (const rawSegment of pointer.split('/')) {
    let segment;
    try {
      segment = decodeURIComponent(rawSegment);
    } catch {
      return undefined; // Malformed %-escape in the ref.
    }
    segment = segment.replace(/~1/g, '/').replace(/~0/g, '~');
    if (!isObject(value) && !Array.isArray(value)) return undefined;
    // Only own properties: never walk into prototypes such as "__proto__".
    if (!Object.prototype.hasOwnProperty.call(value, segment)) return undefined;
    value = /** @type {any} */ (value)[segment];
  }
  return value;
}

/**
 * A plain object (not null, not an array)?
 * @param {unknown} value
 * @returns {value is Record<string, any>}
 */
export function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * The value if it's an array, otherwise an empty array.
 * @param {unknown} value
 * @returns {any[]}
 */
export function asArray(value) {
  return Array.isArray(value) ? value : [];
}

/**
 * A real, finite number?
 * @param {unknown} value
 * @returns {value is number}
 */
export function isNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}
