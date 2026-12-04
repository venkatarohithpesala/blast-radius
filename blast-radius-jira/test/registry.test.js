/**
 * Tests for the consumer registry format and validation.
 * Run with:  npm test
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { validateRegistry, parseRegistryYaml, registryToYaml, emptyRegistry, LIMITS } from '../src/domain/registry.js';
import { parseOperation, operationKey } from '../src/domain/operations.js';
import { demoRegistry } from './helpers/demo.js';

/** A minimal valid registry; override parts per test. */
function registry({ apis, consumers } = {}) {
  return {
    apis: apis ?? [{ id: 'payments-api', name: 'Payments API', repository: 'ws/payments-api', contractFile: 'openapi.yaml', providerProject: 'PAY' }],
    consumers: consumers ?? [
      { team: 'Checkout', project: 'CHK', owner: 'acc-1', uses: [{ api: 'payments-api', operations: ['POST /refunds'] }] },
    ],
  };
}

/** Assert that validation fails with a message matching `pattern`. */
function assertError(input, pattern) {
  const { registry: result, errors } = validateRegistry(input);
  assert.equal(result, null);
  assert.ok(errors.some((error) => pattern.test(error)), `expected ${pattern} in:\n${errors.join('\n')}`);
}

describe('operations', () => {
  test('parses and tidies operations', () => {
    assert.deepEqual(parseOperation(' get /refunds/{id} '), { method: 'GET', path: '/refunds/{id}' });
    for (const bad of ['', 'GET', 'FETCH /a', 'GET refunds', 'GET /a b', 42, null]) {
      assert.equal(parseOperation(bad), null, String(bad));
    }
  });

  test('operationKey ignores parameter names, case of the method and trailing slashes', () => {
    assert.equal(operationKey({ method: 'get', path: '/refunds/{id}/' }), 'GET /refunds/{}');
    assert.equal(operationKey({ method: 'GET', path: '/refunds/{refundId}' }), 'GET /refunds/{}');
    assert.equal(operationKey({ method: 'GET', path: '/' }), 'GET /');
  });
});

describe('validateRegistry', () => {
  test('accepts the demo registry and tidies it', () => {
    const result = demoRegistry();
    assert.equal(result.apis.length, 1);
    assert.deepEqual(result.consumers.map((c) => [c.id, c.team, c.project]), [
      ['checkout', 'Checkout', 'CHK'],
      ['ledger', 'Ledger', 'LED'],
    ]);
  });

  test('normalises repository case, operations and duplicates', () => {
    const { registry: result } = validateRegistry(
      registry({
        apis: [{ id: 'a', name: 'A', repository: 'WS/Repo', contractFile: 'openapi.yaml', providerProject: 'PAY' }],
        consumers: [{ team: 'T', project: 'CHK', owner: 'acc', uses: [{ api: 'a', operations: ['get /x/{id}', 'GET /x/{other}'] }] }],
      }),
    );
    assert.ok(result);
    assert.equal(result.apis[0].repository, 'ws/repo');
    assert.deepEqual(result.consumers[0].uses[0].operations, ['GET /x/{id}']);
  });

  test('an empty registry is valid', () => {
    assert.deepEqual(validateRegistry(emptyRegistry()), { registry: { apis: [], consumers: [] }, errors: [] });
  });

  test('reports each problem with its position', () => {
    assertError('nope', /must be an object/);
    assertError({ apis: 'x' }, /"apis" must be a list/);
    assertError(registry({ apis: [{ id: 'Bad Id', name: 'A', repository: 'ws/r', contractFile: 'o.yaml', providerProject: 'PAY' }] }), /apis\[1\]\.id: "Bad Id"/);
    assertError(registry({ apis: [{ id: 'a', name: 'A', repository: 'no-slash', contractFile: 'o.yaml', providerProject: 'PAY' }] }), /workspace\/repo/);
    assertError(registry({ apis: [{ id: 'a', name: 'A', repository: 'ws/r', contractFile: '../etc/passwd', providerProject: 'PAY' }] }), /inside the repository/);
    assertError(registry({ apis: [{ id: 'a', name: 'A', repository: 'ws/r', contractFile: 'o.yaml', providerProject: 'pay' }] }), /not a Jira space key/);
    assertError(registry({ consumers: [{ team: 'T', project: 'CHK', owner: 'acc', uses: [] }] }), /consumers\[1\] \(T\)\.uses: list at least one/);
    assertError(registry({ consumers: [{ team: 'T', project: 'CHK', owner: 'acc', uses: [{ api: 'missing', operations: ['GET /a'] }] }] }), /no API with id "missing"/);
    assertError(registry({ consumers: [{ team: 'T', project: 'CHK', owner: 'acc', uses: [{ api: 'payments-api', operations: ['FETCH /a'] }] }] }), /"FETCH \/a" is not like "GET \/path"/);
    assertError(registry({ consumers: [{ team: 'T', project: 'CHK', owner: 'has space', uses: [{ api: 'payments-api', operations: ['GET /a'] }] }] }), /must be a Jira account ID/);
    assertError(registry({ consumers: [{ team: '', project: 'CHK', owner: 'acc', uses: [] }] }), /team: is required/);
  });

  test('rejects duplicates', () => {
    const api = { id: 'a', name: 'A', repository: 'ws/r', contractFile: 'o.yaml', providerProject: 'PAY' };
    assertError(registry({ apis: [api, { ...api }] }), /API id "a" is used more than once/);
    const consumer = { team: 'Checkout', project: 'CHK', owner: 'acc', uses: [{ api: 'payments-api', operations: ['GET /a'] }] };
    assertError(registry({ consumers: [consumer, { ...consumer, id: 'other' }] }), /Team "Checkout" is listed more than once/);
    assertError(
      registry({ consumers: [{ ...consumer, uses: [{ api: 'payments-api', operations: ['GET /a'] }, { api: 'payments-api', operations: ['GET /b'] }] }] }),
      /listed more than once; put all its operations in one entry/,
    );
  });

  test('enforces size limits', () => {
    const apis = Array.from({ length: LIMITS.apis + 1 }, (_, i) => ({ id: `a${i}`, name: 'A', repository: 'ws/r', contractFile: `o${i}.yaml`, providerProject: 'PAY' }));
    assertError({ apis, consumers: [] }, /At most 50 APIs/);
  });
});

describe('YAML import and export', () => {
  test('round-trips through YAML', () => {
    const original = demoRegistry();
    const { registry: again } = parseRegistryYaml(registryToYaml(original));
    assert.deepEqual(again, original);
  });

  test('explains broken or empty files', () => {
    assert.match(parseRegistryYaml('').errors[0], /empty/);
    assert.match(parseRegistryYaml('apis: [').errors[0], /can't be read/);
    assert.match(parseRegistryYaml('x'.repeat(LIMITS.yamlBytes + 1)).errors[0], /larger than 256 KB/);
  });

  test('rejects YAML alias bombs', () => {
    const bomb = ['a: &a ["x","x","x","x","x","x","x","x","x","x"]', 'b: &b [*a,*a,*a,*a,*a,*a,*a,*a,*a,*a]', 'c: &c [*b,*b,*b,*b,*b,*b,*b,*b,*b,*b]', 'd: [*c,*c,*c,*c,*c,*c,*c,*c,*c,*c]'].join('\n');
    assert.match(parseRegistryYaml(bomb).errors[0], /can't be read/);
  });
});
