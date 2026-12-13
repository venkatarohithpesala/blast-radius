// @ts-check
/**
 * The consumer registry: which APIs exist, and which teams use which of
 * their operations.
 *
 * One format is used everywhere (storage, admin page, YAML import/export):
 *
 *   apis:
 *     - id: payments-api                       # short unique name (a-z, 0-9, -)
 *       name: Payments API
 *       repository: vr-codegeist/payments-api  # Bitbucket "workspace/repo"
 *       contractFile: openapi.yaml             # path of the OpenAPI file in that repo
 *       providerProject: PAY                   # Jira space of the team that owns the API
 *   consumers:
 *     - id: checkout                           # optional; made from the team name if missing
 *       team: Checkout
 *       project: CHK                           # Jira space where migration work goes
 *       owner: 712020:3f2a...                  # Jira account ID of the person who acknowledges
 *       uses:
 *         - api: payments-api
 *           operations:
 *             - POST /refunds
 *             - GET /refunds/{refundId}
 *
 * Everything coming in (admin page, YAML file) is validated here, with error
 * messages that say exactly which entry is wrong.
 */
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { parseOperation, operationKey, formatOperation } from './operations.js';

/** Limits keep storage, matching and the admin page fast and predictable. */
export const LIMITS = Object.freeze({
  apis: 50,
  consumers: 200,
  usesPerConsumer: 50,
  operationsPerUse: 200,
  textLength: 100,
  yamlBytes: 256 * 1024,
});

const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;
const PROJECT_KEY_PATTERN = /^[A-Z][A-Z0-9_]{1,9}$/;
const ACCOUNT_ID_PATTERN = /^[A-Za-z0-9:_-]{1,128}$/;
const REPOSITORY_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/**
 * @typedef {Object} Api
 * @property {string} id
 * @property {string} name
 * @property {string} repository       Lower-case "workspace/repo".
 * @property {string} contractFile
 * @property {string} providerProject  Jira project key, e.g. "PAY".
 */

/**
 * @typedef {Object} ConsumerUse
 * @property {string} api              An Api id.
 * @property {string[]} operations     Tidy "METHOD /path" strings, no duplicates.
 */

/**
 * @typedef {Object} Consumer
 * @property {string} id
 * @property {string} team
 * @property {string} project          Jira project key, e.g. "CHK".
 * @property {string} owner            Jira account ID.
 * @property {ConsumerUse[]} uses
 */

/** @typedef {{ apis: Api[], consumers: Consumer[] }} Registry */

/**
 * @typedef {{ registry: Registry, errors: [] } | { registry: null, errors: string[] }} RegistryResult
 */

/** An empty registry, used before an admin sets one up. */
export function emptyRegistry() {
  return /** @type {Registry} */ ({ apis: [], consumers: [] });
}

/**
 * Check a registry and return a clean copy, or a list of every problem found.
 *
 * @param {unknown} input
 * @returns {RegistryResult}
 */
export function validateRegistry(input) {
  /** @type {string[]} */
  const errors = [];
  const data = isObject(input) ? input : {};
  if (!isObject(input)) errors.push('The registry must be an object with "apis" and "consumers".');

  const rawApis = data.apis ?? [];
  const rawConsumers = data.consumers ?? [];
  if (!Array.isArray(rawApis)) errors.push('"apis" must be a list.');
  if (!Array.isArray(rawConsumers)) errors.push('"consumers" must be a list.');
  if (Array.isArray(rawApis) && rawApis.length > LIMITS.apis) errors.push(`At most ${LIMITS.apis} APIs are allowed.`);
  if (Array.isArray(rawConsumers) && rawConsumers.length > LIMITS.consumers) {
    errors.push(`At most ${LIMITS.consumers} consumers are allowed.`);
  }
  if (errors.length > 0) return { registry: null, errors };

  const apis = /** @type {unknown[]} */ (rawApis).map((raw, index) => readApi(raw, `apis[${index + 1}]`, errors));
  const apiIds = new Set();
  for (const api of apis) {
    if (!api) continue;
    if (apiIds.has(api.id)) errors.push(`API id "${api.id}" is used more than once.`);
    apiIds.add(api.id);
  }

  const consumers = /** @type {unknown[]} */ (rawConsumers).map((raw, index) =>
    readConsumer(raw, `consumers[${index + 1}]`, apiIds, errors),
  );
  const consumerIds = new Set();
  const teamNames = new Set();
  for (const consumer of consumers) {
    if (!consumer) continue;
    if (consumerIds.has(consumer.id)) errors.push(`Consumer id "${consumer.id}" is used more than once.`);
    if (teamNames.has(consumer.team.toLowerCase())) errors.push(`Team "${consumer.team}" is listed more than once.`);
    consumerIds.add(consumer.id);
    teamNames.add(consumer.team.toLowerCase());
  }

  if (errors.length > 0) return { registry: null, errors };
  return {
    registry: {
      apis: /** @type {Api[]} */ (apis),
      consumers: /** @type {Consumer[]} */ (consumers),
    },
    errors: [],
  };
}

/**
 * Read a registry from YAML text (the bulk import).
 *
 * @param {string} text
 * @returns {RegistryResult}
 */
export function parseRegistryYaml(text) {
  if (typeof text !== 'string' || text.trim() === '') {
    return { registry: null, errors: ['The file is empty.'] };
  }
  if (Buffer.byteLength(text, 'utf8') > LIMITS.yamlBytes) {
    return { registry: null, errors: [`The file is larger than ${LIMITS.yamlBytes / 1024} KB.`] };
  }
  let data;
  try {
    // maxAliasCount stops "YAML bomb" files that expand aliases exponentially.
    data = parseYaml(text, { maxAliasCount: 100 });
  } catch (error) {
    return { registry: null, errors: [`The YAML can't be read: ${error instanceof Error ? error.message : String(error)}`] };
  }
  return validateRegistry(data);
}

/**
 * Write a registry as YAML (the export, and the starting point for editing).
 * @param {Registry} registry
 */
export function registryToYaml(registry) {
  return stringifyYaml(registry, { lineWidth: 0 });
}

// ---------------------------------------------------------------------------
// Reading single entries
// ---------------------------------------------------------------------------

/**
 * @param {unknown} raw
 * @param {string} where   Position for error messages, e.g. "apis[2]".
 * @param {string[]} errors
 * @returns {Api | null}
 */
function readApi(raw, where, errors) {
  if (!isObject(raw)) {
    errors.push(`${where}: must be an object.`);
    return null;
  }
  const before = errors.length;
  const id = readText(raw.id, `${where}.id`, errors);
  const name = readText(raw.name, `${where}.name`, errors);
  const repository = readText(raw.repository, `${where}.repository`, errors);
  const contractFile = readText(raw.contractFile, `${where}.contractFile`, errors, 300);
  const providerProject = readText(raw.providerProject, `${where}.providerProject`, errors);

  if (id && !ID_PATTERN.test(id)) errors.push(`${where}.id: "${id}" must use only a-z, 0-9 and "-".`);
  if (repository && !REPOSITORY_PATTERN.test(repository)) {
    errors.push(`${where}.repository: "${repository}" must look like "workspace/repo".`);
  }
  if (contractFile && (contractFile.startsWith('/') || contractFile.includes('..'))) {
    errors.push(`${where}.contractFile: use a path inside the repository, like "openapi.yaml".`);
  }
  if (providerProject && !PROJECT_KEY_PATTERN.test(providerProject)) {
    errors.push(`${where}.providerProject: "${providerProject}" is not a Jira space key like "PAY".`);
  }
  if (errors.length > before) return null;

  return {
    id: /** @type {string} */ (id),
    name: /** @type {string} */ (name),
    repository: /** @type {string} */ (repository).toLowerCase(),
    contractFile: /** @type {string} */ (contractFile),
    providerProject: /** @type {string} */ (providerProject),
  };
}

/**
 * @param {unknown} raw
 * @param {string} where
 * @param {Set<string>} apiIds  Known API ids, to check references.
 * @param {string[]} errors
 * @returns {Consumer | null}
 */
function readConsumer(raw, where, apiIds, errors) {
  if (!isObject(raw)) {
    errors.push(`${where}: must be an object.`);
    return null;
  }
  const before = errors.length;
  const team = readText(raw.team, `${where}.team`, errors);
  const project = readText(raw.project, `${where}.project`, errors);
  const owner = readText(raw.owner, `${where}.owner`, errors, 128);
  const id = raw.id === undefined && team ? slugify(team) : readText(raw.id, `${where}.id`, errors);
  const label = team ? `${where} (${team})` : where;

  if (id !== null && !ID_PATTERN.test(id)) errors.push(`${label}.id: "${id}" must use only a-z, 0-9 and "-".`);
  if (project && !PROJECT_KEY_PATTERN.test(project)) {
    errors.push(`${label}.project: "${project}" is not a Jira space key like "CHK".`);
  }
  if (owner && !ACCOUNT_ID_PATTERN.test(owner)) errors.push(`${label}.owner: must be a Jira account ID.`);

  /** @type {ConsumerUse[]} */
  const uses = [];
  if (!Array.isArray(raw.uses) || raw.uses.length === 0) {
    errors.push(`${label}.uses: list at least one API this team uses.`);
  } else if (raw.uses.length > LIMITS.usesPerConsumer) {
    errors.push(`${label}.uses: at most ${LIMITS.usesPerConsumer} entries.`);
  } else {
    const seenApis = new Set();
    raw.uses.forEach((rawUse, index) => {
      const use = readUse(rawUse, `${label}.uses[${index + 1}]`, apiIds, errors);
      if (!use) return;
      if (seenApis.has(use.api)) {
        errors.push(`${label}.uses: API "${use.api}" is listed more than once; put all its operations in one entry.`);
        return;
      }
      seenApis.add(use.api);
      uses.push(use);
    });
  }
  if (errors.length > before) return null;

  return {
    id: /** @type {string} */ (id),
    team: /** @type {string} */ (team),
    project: /** @type {string} */ (project),
    owner: /** @type {string} */ (owner),
    uses,
  };
}

/**
 * @param {unknown} raw
 * @param {string} where
 * @param {Set<string>} apiIds
 * @param {string[]} errors
 * @returns {ConsumerUse | null}
 */
function readUse(raw, where, apiIds, errors) {
  if (!isObject(raw)) {
    errors.push(`${where}: must be an object with "api" and "operations".`);
    return null;
  }
  const api = readText(raw.api, `${where}.api`, errors);
  if (api && !apiIds.has(api)) {
    errors.push(`${where}.api: no API with id "${api}".`);
    return null;
  }
  if (!Array.isArray(raw.operations) || raw.operations.length === 0) {
    errors.push(`${where}.operations: list at least one operation, like "POST /refunds".`);
    return null;
  }
  if (raw.operations.length > LIMITS.operationsPerUse) {
    errors.push(`${where}.operations: at most ${LIMITS.operationsPerUse} entries.`);
    return null;
  }

  /** @type {string[]} */
  const operations = [];
  const seen = new Set();
  let valid = Boolean(api);
  raw.operations.forEach((rawOperation, index) => {
    const operation = parseOperation(rawOperation);
    if (!operation) {
      errors.push(`${where}.operations[${index + 1}]: "${String(rawOperation)}" is not like "GET /path".`);
      valid = false;
      return;
    }
    const key = operationKey(operation);
    if (seen.has(key)) return; // Same operation written twice: keep one, no error.
    seen.add(key);
    operations.push(formatOperation(operation));
  });
  return valid ? { api: /** @type {string} */ (api), operations } : null;
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

/**
 * A required, trimmed, non-empty string of limited length.
 * @param {unknown} value
 * @param {string} where
 * @param {string[]} errors
 * @param {number} [maxLength]
 * @returns {string | null}
 */
function readText(value, where, errors, maxLength = LIMITS.textLength) {
  if (typeof value !== 'string' || value.trim() === '') {
    errors.push(`${where}: is required.`);
    return null;
  }
  const text = value.trim();
  if (text.length > maxLength) {
    errors.push(`${where}: must be at most ${maxLength} characters.`);
    return null;
  }
  return text;
}

/**
 * "Ledger Team" to "ledger-team"
 * @param {string} text
 */
function slugify(text) {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63);
}

/**
 * @param {unknown} value
 * @returns {value is Record<string, any>}
 */
function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
