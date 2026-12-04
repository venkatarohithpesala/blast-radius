/**
 * Unit tests for reading contract files.
 * Run with:  npm test
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import {
  isContractFile,
  parseContract,
  ContractParseError,
  MAX_CONTRACT_BYTES,
} from '../src/contract/parse-contract.js';

/** Assert that parsing fails with a specific reason code. */
function assertFails(text, filePath, reason) {
  assert.throws(
    () => parseContract(text, filePath),
    (error) => error instanceof ContractParseError && error.reason === reason,
  );
}

describe('isContractFile', () => {
  test('recognises contract file names in any folder', () => {
    for (const path of [
      'openapi.yaml',
      'openapi.yml',
      'openapi.json',
      'api/openapi.yaml',
      'specs/payments.openapi.yml',
      'docs/swagger.json',
      'OpenAPI.YAML',
    ]) {
      assert.equal(isContractFile(path), true, path);
    }
  });

  test('ignores other files', () => {
    for (const path of ['README.md', 'src/openapi.js', 'openapi/README.md', 'config.yaml', '', undefined, null]) {
      assert.equal(isContractFile(path), false, String(path));
    }
  });
});

describe('parseContract', () => {
  test('parses YAML', () => {
    const spec = parseContract('openapi: 3.0.3\ninfo:\n  title: T\n  version: "1"\npaths: {}\n', 'openapi.yaml');
    assert.equal(spec.openapi, '3.0.3');
  });

  test('parses JSON', () => {
    const spec = parseContract('{"openapi":"3.1.0","paths":{}}', 'openapi.json');
    assert.equal(spec.openapi, '3.1.0');
  });

  test('rejects broken YAML and JSON', () => {
    assertFails('openapi: [unclosed', 'openapi.yaml', 'invalid_syntax');
    assertFails('{"openapi": ', 'openapi.json', 'invalid_syntax');
  });

  test('rejects files that are not OpenAPI', () => {
    assertFails('just: a config\n', 'openapi.yaml', 'not_openapi');
    assertFails('- a\n- list\n', 'openapi.yaml', 'not_openapi');
    assertFails('', 'openapi.yaml', 'not_openapi');
  });

  test('rejects Swagger 2.0 and unknown major versions', () => {
    assertFails('swagger: "2.0"\npaths: {}\n', 'swagger.yaml', 'unsupported_version');
    assertFails('openapi: 4.0.0\npaths: {}\n', 'openapi.yaml', 'unsupported_version');
  });

  test('rejects files above the size limit', () => {
    const huge = `openapi: 3.0.3\ndescription: "${'x'.repeat(MAX_CONTRACT_BYTES)}"\n`;
    assertFails(huge, 'openapi.yaml', 'too_large');
  });

  test('rejects YAML alias bombs', () => {
    const bomb = [
      'a: &a ["x","x","x","x","x","x","x","x","x","x"]',
      'b: &b [*a,*a,*a,*a,*a,*a,*a,*a,*a,*a]',
      'c: &c [*b,*b,*b,*b,*b,*b,*b,*b,*b,*b]',
      'd: &d [*c,*c,*c,*c,*c,*c,*c,*c,*c,*c]',
      'e: &e [*d,*d,*d,*d,*d,*d,*d,*d,*d,*d]',
      'openapi: 3.0.3',
    ].join('\n');
    assertFails(bomb, 'openapi.yaml', 'invalid_syntax');
  });
});
