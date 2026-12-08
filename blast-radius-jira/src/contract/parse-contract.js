// @ts-check
/**
 * Reading OpenAPI contract files.
 *
 * This module knows two things:
 *   1. Which file paths in a repository look like OpenAPI contracts.
 *   2. How to turn the text of such a file into a plain JavaScript object,
 *      with clear errors when the file is not valid OpenAPI 3.x.
 *
 * It has no Forge or Bitbucket code in it, so it can be unit tested locally.
 */
import { parse as parseYaml } from 'yaml';

/**
 * File names we treat as OpenAPI contracts: any YAML/JSON file whose name
 * contains "openapi" or "swagger", in any folder. Examples that match:
 *   openapi.yaml, api/openapi.json, specs/payments.openapi.yml, swagger.yaml
 */
const CONTRACT_FILE_PATTERN = /(^|\/)[^/]*(openapi|swagger)[^/]*\.(ya?ml|json)$/i;

/**
 * Upper limit on contract size. Real specs are rarely above a few hundred KB;
 * the limit protects the function's memory and time budget from huge files.
 */
export const MAX_CONTRACT_BYTES = 2 * 1024 * 1024; // 2 MB

/**
 * Error thrown when a contract file can't be used.
 * `reason` is a short, stable code that callers can switch on:
 *   - 'too_large'           the file is bigger than MAX_CONTRACT_BYTES
 *   - 'invalid_syntax'      the YAML/JSON can't be parsed
 *   - 'not_openapi'         it parses, but isn't an OpenAPI document
 *   - 'unsupported_version' it's OpenAPI/Swagger, but not version 3.x
 */
export class ContractParseError extends Error {
  /**
   * @param {'too_large'|'invalid_syntax'|'not_openapi'|'unsupported_version'} reason
   * @param {string} message
   */
  constructor(reason, message) {
    super(message);
    this.name = 'ContractParseError';
    this.reason = reason;
  }
}

/**
 * Does this repository path look like an OpenAPI contract file?
 * @param {string} filePath  Path relative to the repository root, e.g. "api/openapi.yaml".
 * @returns {boolean}
 */
export function isContractFile(filePath) {
  return typeof filePath === 'string' && CONTRACT_FILE_PATTERN.test(filePath);
}

/**
 * Parse the text of a contract file into an OpenAPI 3.x object.
 *
 * @param {string} text      The raw file contents.
 * @param {string} filePath  Used to choose JSON vs YAML and to make error messages clear.
 * @returns {Record<string, any>} The parsed OpenAPI document.
 * @throws {ContractParseError}
 */
export function parseContract(text, filePath) {
  if (typeof text !== 'string') {
    throw new ContractParseError('invalid_syntax', `${filePath}: file content is not text`);
  }
  if (Buffer.byteLength(text, 'utf8') > MAX_CONTRACT_BYTES) {
    throw new ContractParseError(
      'too_large',
      `${filePath}: file is larger than ${MAX_CONTRACT_BYTES / 1024 / 1024} MB`,
    );
  }

  let document;
  try {
    document = filePath.toLowerCase().endsWith('.json')
      ? JSON.parse(text)
      : // maxAliasCount stops "YAML bomb" files that expand aliases exponentially.
        parseYaml(text, { maxAliasCount: 100 });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new ContractParseError('invalid_syntax', `${filePath}: ${reason}`);
  }

  if (document === null || typeof document !== 'object' || Array.isArray(document)) {
    throw new ContractParseError('not_openapi', `${filePath}: not an OpenAPI document`);
  }
  if (typeof document.swagger === 'string') {
    throw new ContractParseError(
      'unsupported_version',
      `${filePath}: Swagger ${document.swagger} is not supported; please use OpenAPI 3.x`,
    );
  }
  if (typeof document.openapi !== 'string') {
    throw new ContractParseError('not_openapi', `${filePath}: missing the "openapi" version field`);
  }
  if (!document.openapi.startsWith('3.')) {
    throw new ContractParseError(
      'unsupported_version',
      `${filePath}: OpenAPI ${document.openapi} is not supported; please use OpenAPI 3.x`,
    );
  }
  return document;
}
