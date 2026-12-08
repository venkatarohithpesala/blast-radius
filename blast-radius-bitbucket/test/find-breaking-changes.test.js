/**
 * Unit tests for the breaking-change classifier.
 * Run with:  npm test
 *
 * Most tests build two tiny OpenAPI documents ("before" and "after") and
 * check exactly which breaking changes are reported. The last group runs the
 * real demo contract (test/fixtures) through the classifier end to end.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { findBreakingChanges } from '../src/contract/find-breaking-changes.js';
import { parseContract } from '../src/contract/parse-contract.js';

// ---------------------------------------------------------------------------
// Helpers to build small contracts
// ---------------------------------------------------------------------------

/** A minimal valid OpenAPI document. */
function spec({ paths = {}, schemas = {}, security } = {}) {
  return {
    openapi: '3.0.3',
    info: { title: 'Test', version: '1.0.0' },
    ...(security ? { security } : {}),
    paths,
    components: { schemas },
  };
}

/** GET /items/{id} returning the given response schema. */
function getItem(responseSchema, extra = {}) {
  return {
    '/items/{id}': {
      get: {
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: { description: 'ok', content: { 'application/json': { schema: responseSchema } } },
        },
        ...extra,
      },
    },
  };
}

/** POST /items accepting the given request body schema. */
function postItem(requestSchema, extra = {}) {
  return {
    '/items': {
      post: {
        requestBody: { required: true, content: { 'application/json': { schema: requestSchema } } },
        responses: { 201: { description: 'created' } },
        ...extra,
      },
    },
  };
}

/** Only the kinds, for short assertions. */
const kinds = (changes) => changes.map((change) => change.kind);

// ---------------------------------------------------------------------------
// No change / safe changes
// ---------------------------------------------------------------------------

describe('safe changes are not reported', () => {
  test('identical contracts', () => {
    const contract = spec({ paths: getItem({ type: 'object', properties: { a: { type: 'string' } } }) });
    assert.deepEqual(findBreakingChanges(contract, structuredClone(contract)), []);
  });

  test('adding a new operation', () => {
    const before = spec({ paths: getItem({ type: 'object' }) });
    const after = spec({ paths: { ...getItem({ type: 'object' }), ...postItem({ type: 'object' }) } });
    assert.deepEqual(findBreakingChanges(before, after), []);
  });

  test('adding an optional request field and a new response field', () => {
    const before = spec({
      paths: {
        ...postItem({ type: 'object', properties: { name: { type: 'string' } } }),
        ...getItem({ type: 'object', properties: { name: { type: 'string' } } }),
      },
    });
    const after = spec({
      paths: {
        ...postItem({ type: 'object', properties: { name: { type: 'string' }, note: { type: 'string' } } }),
        ...getItem({ type: 'object', properties: { name: { type: 'string' }, note: { type: 'string' } } }),
      },
    });
    assert.deepEqual(findBreakingChanges(before, after), []);
  });

  test('adding an optional query parameter', () => {
    const before = spec({ paths: getItem({ type: 'object' }) });
    const after = spec({
      paths: getItem({ type: 'object' }, {
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'expand', in: 'query', required: false, schema: { type: 'string' } },
        ],
      }),
    });
    assert.deepEqual(findBreakingChanges(before, after), []);
  });

  test('removing a request field when extra fields are still allowed', () => {
    const before = spec({ paths: postItem({ type: 'object', properties: { a: { type: 'string' }, b: { type: 'string' } } }) });
    const after = spec({ paths: postItem({ type: 'object', properties: { a: { type: 'string' } } }) });
    assert.deepEqual(findBreakingChanges(before, after), []);
  });

  test('widening a request type from integer to number', () => {
    const before = spec({ paths: postItem({ type: 'object', properties: { n: { type: 'integer' } } }) });
    const after = spec({ paths: postItem({ type: 'object', properties: { n: { type: 'number' } } }) });
    assert.deepEqual(findBreakingChanges(before, after), []);
  });

  test('adding a request enum value and removing a response enum value', () => {
    const before = spec({
      paths: {
        ...postItem({ type: 'object', properties: { s: { type: 'string', enum: ['a', 'b'] } } }),
        ...getItem({ type: 'object', properties: { s: { type: 'string', enum: ['a', 'b'] } } }),
      },
    });
    const after = spec({
      paths: {
        ...postItem({ type: 'object', properties: { s: { type: 'string', enum: ['a', 'b', 'c'] } } }),
        ...getItem({ type: 'object', properties: { s: { type: 'string', enum: ['a'] } } }),
      },
    });
    assert.deepEqual(findBreakingChanges(before, after), []);
  });

  test('relaxing a request limit', () => {
    const before = spec({ paths: postItem({ type: 'object', properties: { s: { type: 'string', maxLength: 10 } } }) });
    const after = spec({ paths: postItem({ type: 'object', properties: { s: { type: 'string', maxLength: 50 } } }) });
    assert.deepEqual(findBreakingChanges(before, after), []);
  });

  test('renaming a path parameter keeps the same operation', () => {
    const before = spec({ paths: { '/items/{id}': { get: { responses: { 200: { description: 'ok' } } } } } });
    const after = spec({ paths: { '/items/{itemId}': { get: { responses: { 200: { description: 'ok' } } } } } });
    assert.deepEqual(findBreakingChanges(before, after), []);
  });

  test('changes to error responses are ignored', () => {
    const before = spec({ paths: getItem({ type: 'object' }, { responses: { 200: { description: 'ok' }, 404: { description: 'nf' } } }) });
    const after = spec({ paths: getItem({ type: 'object' }, { responses: { 200: { description: 'ok' } } }) });
    assert.deepEqual(findBreakingChanges(before, after), []);
  });
});

// ---------------------------------------------------------------------------
// Operations and responses
// ---------------------------------------------------------------------------

describe('operations and responses', () => {
  test('removed operation', () => {
    const before = spec({ paths: { ...getItem({ type: 'object' }), ...postItem({ type: 'object' }) } });
    const after = spec({ paths: getItem({ type: 'object' }) });
    assert.deepEqual(findBreakingChanges(before, after), [
      { method: 'POST', path: '/items', kind: 'operation_removed', detail: 'POST /items was removed', subject: 'operation' },
    ]);
  });

  test('removed whole path reports every operation on it', () => {
    const before = spec({
      paths: { '/x': { get: { responses: { 200: { description: 'ok' } } }, delete: { responses: { 204: { description: 'ok' } } } } },
    });
    assert.deepEqual(
      findBreakingChanges(before, spec()).map((c) => `${c.method} ${c.kind}`),
      ['GET operation_removed', 'DELETE operation_removed'],
    );
  });

  test('removed success response code', () => {
    const before = spec({ paths: getItem({ type: 'object' }) });
    const after = spec({ paths: getItem({ type: 'object' }, { responses: { 202: { description: 'accepted' } } }) });
    assert.deepEqual(kinds(findBreakingChanges(before, after)), ['response_removed']);
  });

  test('removed response media type', () => {
    const before = spec({ paths: getItem({ type: 'object' }) });
    const after = spec({
      paths: getItem({ type: 'object' }, {
        responses: { 200: { description: 'ok', content: { 'application/xml': { schema: { type: 'object' } } } } },
      }),
    });
    assert.deepEqual(kinds(findBreakingChanges(before, after)), ['response_media_type_removed']);
  });

  test('authentication added to an open operation', () => {
    const before = spec({ paths: getItem({ type: 'object' }) });
    const after = spec({ paths: getItem({ type: 'object' }, { security: [{ bearerAuth: [] }] }) });
    assert.deepEqual(kinds(findBreakingChanges(before, after)), ['security_added']);
  });

  test('optional authentication ({} entry) does not count as required', () => {
    const before = spec({ paths: getItem({ type: 'object' }) });
    const after = spec({ paths: getItem({ type: 'object' }, { security: [{}, { bearerAuth: [] }] }) });
    assert.deepEqual(findBreakingChanges(before, after), []);
  });
});

// ---------------------------------------------------------------------------
// Response data
// ---------------------------------------------------------------------------

describe('response data', () => {
  test('removed response field', () => {
    const before = spec({ paths: getItem({ type: 'object', properties: { id: { type: 'string' }, reason: { type: 'string' } } }) });
    const after = spec({ paths: getItem({ type: 'object', properties: { id: { type: 'string' } } }) });
    assert.deepEqual(findBreakingChanges(before, after), [
      {
        method: 'GET',
        path: '/items/{id}',
        kind: 'response_property_removed',
        detail: 'Response 200: field "reason" was removed',
        subject: 'response:200|reason',
      },
    ]);
  });

  test('removed nested field inside an array', () => {
    const item = (props) => ({ type: 'object', properties: props });
    const before = spec({ paths: getItem({ type: 'object', properties: { data: { type: 'array', items: item({ a: { type: 'string' }, b: { type: 'string' } }) } } }) });
    const after = spec({ paths: getItem({ type: 'object', properties: { data: { type: 'array', items: item({ a: { type: 'string' } }) } } }) });
    assert.deepEqual(findBreakingChanges(before, after).map((c) => c.detail), ['Response 200: field "data[].b" was removed']);
  });

  test('a response that is itself a list: fields are named per list item', () => {
    const list = (props) => ({ type: 'array', items: { type: 'object', properties: props } });
    const removed = findBreakingChanges(
      spec({ paths: getItem(list({ a: { type: 'string' }, b: { type: 'string' } })) }),
      spec({ paths: getItem(list({ a: { type: 'string' } })) }),
    );
    assert.deepEqual(removed.map((c) => c.detail), ['Response 200: field "b" in each list item was removed']);

    const retyped = findBreakingChanges(
      spec({ paths: getItem({ type: 'array', items: { type: 'string' } }) }),
      spec({ paths: getItem({ type: 'array', items: { type: 'integer' } }) }),
    );
    assert.equal(retyped.length, 1);
    assert.match(retyped[0].detail, /^Response 200: each list item changed type from string to integer$/);
  });

  test('response field that may now be missing', () => {
    const before = spec({ paths: getItem({ type: 'object', required: ['id'], properties: { id: { type: 'string' } } }) });
    const after = spec({ paths: getItem({ type: 'object', properties: { id: { type: 'string' } } }) });
    assert.deepEqual(kinds(findBreakingChanges(before, after)), ['response_property_became_optional']);
  });

  test('new response enum value', () => {
    const before = spec({ paths: getItem({ type: 'object', properties: { s: { type: 'string', enum: ['a'] } } }) });
    const after = spec({ paths: getItem({ type: 'object', properties: { s: { type: 'string', enum: ['a', 'z'] } } }) });
    assert.deepEqual(findBreakingChanges(before, after).map((c) => c.detail), ['Response 200: field "s" can now return: "z"']);
  });

  test('response field that may now be null', () => {
    const before = spec({ paths: getItem({ type: 'object', properties: { s: { type: 'string' } } }) });
    const after = spec({ paths: getItem({ type: 'object', properties: { s: { type: 'string', nullable: true } } }) });
    assert.deepEqual(findBreakingChanges(before, after).map((c) => c.detail), [
      'Response 200: field "s" changed type from string to nullable string',
    ]);
  });

  test('writeOnly fields are ignored in responses', () => {
    const before = spec({ paths: getItem({ type: 'object', properties: { pin: { type: 'string', writeOnly: true } } }) });
    const after = spec({ paths: getItem({ type: 'object', properties: {} }) });
    assert.deepEqual(findBreakingChanges(before, after), []);
  });
});

// ---------------------------------------------------------------------------
// Request data
// ---------------------------------------------------------------------------

describe('request data', () => {
  test('new required request field', () => {
    const before = spec({ paths: postItem({ type: 'object', properties: { a: { type: 'string' } } }) });
    const after = spec({ paths: postItem({ type: 'object', required: ['b'], properties: { a: { type: 'string' }, b: { type: 'string' } } }) });
    assert.deepEqual(findBreakingChanges(before, after).map((c) => c.detail), [
      'Request body: field "b" was added and is required',
    ]);
  });

  test('optional request field became required', () => {
    const before = spec({ paths: postItem({ type: 'object', properties: { currency: { type: 'string' } } }) });
    const after = spec({ paths: postItem({ type: 'object', required: ['currency'], properties: { currency: { type: 'string' } } }) });
    assert.deepEqual(kinds(findBreakingChanges(before, after)), ['property_became_required']);
  });

  test('readOnly fields are ignored in requests', () => {
    const before = spec({ paths: postItem({ type: 'object', properties: {} }) });
    const after = spec({ paths: postItem({ type: 'object', required: ['id'], properties: { id: { type: 'string', readOnly: true } } }) });
    assert.deepEqual(findBreakingChanges(before, after), []);
  });

  test('removed request field when extra fields are rejected', () => {
    const before = spec({ paths: postItem({ type: 'object', properties: { a: { type: 'string' }, b: { type: 'string' } } }) });
    const after = spec({ paths: postItem({ type: 'object', additionalProperties: false, properties: { a: { type: 'string' } } }) });
    assert.deepEqual(kinds(findBreakingChanges(before, after)), ['request_property_removed']);
  });

  test('removed request enum value', () => {
    const before = spec({ paths: postItem({ type: 'object', properties: { s: { type: 'string', enum: ['a', 'b'] } } }) });
    const after = spec({ paths: postItem({ type: 'object', properties: { s: { type: 'string', enum: ['a'] } } }) });
    assert.deepEqual(findBreakingChanges(before, after).map((c) => c.detail), ['Request body: field "s" no longer accepts: "b"']);
  });

  test('request type narrowed from number to integer', () => {
    const before = spec({ paths: postItem({ type: 'object', properties: { n: { type: 'number' } } }) });
    const after = spec({ paths: postItem({ type: 'object', properties: { n: { type: 'integer' } } }) });
    assert.deepEqual(kinds(findBreakingChanges(before, after)), ['type_changed']);
  });

  test('tighter request limits', () => {
    const before = spec({ paths: postItem({ type: 'object', properties: { s: { type: 'string', maxLength: 255 } } }) });
    const after = spec({ paths: postItem({ type: 'object', properties: { s: { type: 'string', maxLength: 100, pattern: '^[a-z]+$' } } }) });
    assert.deepEqual(findBreakingChanges(before, after).map((c) => c.detail), [
      'Request body: field "s" has stricter rules: maxLength 255 → 100, pattern added',
    ]);
  });

  test('request body became required', () => {
    const before = spec({ paths: postItem({ type: 'object' }) });
    before.paths['/items'].post.requestBody.required = false;
    const after = spec({ paths: postItem({ type: 'object' }) });
    assert.deepEqual(kinds(findBreakingChanges(before, after)), ['request_body_became_required']);
  });

  test('request media type no longer accepted', () => {
    const before = spec({ paths: postItem({ type: 'object' }) });
    const after = spec({ paths: postItem({ type: 'object' }) });
    after.paths['/items'].post.requestBody.content = { 'application/xml': { schema: { type: 'object' } } };
    assert.deepEqual(kinds(findBreakingChanges(before, after)), ['request_media_type_removed']);
  });

  test('new required query parameter and parameter made required', () => {
    const params = (required) => [
      { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
      { name: 'mode', in: 'query', required, schema: { type: 'string' } },
    ];
    const before = spec({ paths: getItem({ type: 'object' }, { parameters: params(false) }) });
    const after = spec({
      paths: getItem({ type: 'object' }, {
        parameters: [...params(true), { name: 'X-Tenant', in: 'header', required: true, schema: { type: 'string' } }],
      }),
    });
    assert.deepEqual(findBreakingChanges(before, after).map((c) => c.detail), [
      'Query parameter "mode" is now required',
      'Header parameter "X-Tenant" was added and is required',
    ]);
  });

  test('every change has a stable subject saying exactly what changed', () => {
    const params = (required, type) => [
      { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
      { name: 'mode', in: 'query', required, schema: { type, enum: ['a', 'b', 'c'] } },
    ];
    const before = spec({ paths: getItem({ type: 'object', properties: { x: { type: 'string' }, y: { type: 'string' } } }, { parameters: params(false, 'string') }) });
    const after = spec({
      paths: getItem({ type: 'object', properties: {} }, {
        parameters: [...params(true, 'string').slice(0, 1), { name: 'mode', in: 'query', required: true, schema: { type: 'string', enum: ['a'] } }],
        security: [{ apiKey: [] }],
      }),
    });
    const subjects = findBreakingChanges(before, after).map((c) => `${c.kind} ${c.subject}`);
    assert.deepEqual(subjects.sort(), [
      'enum_value_removed parameter:query:mode||["b","c"]',
      'parameter_became_required parameter:query:mode',
      'response_property_removed response:200|x',
      'response_property_removed response:200|y',
      'security_added security',
    ]);
  });

  test('parameter type change', () => {
    const p = (type) => [{ name: 'id', in: 'path', required: true, schema: { type } }];
    const before = spec({ paths: getItem({ type: 'object' }, { parameters: p('string') }) });
    const after = spec({ paths: getItem({ type: 'object' }, { parameters: p('integer') }) });
    assert.deepEqual(findBreakingChanges(before, after).map((c) => c.detail), [
      'Path parameter "id" changed type from string to integer',
    ]);
  });
});

// ---------------------------------------------------------------------------
// $ref, allOf and loops
// ---------------------------------------------------------------------------

describe('$ref, allOf and self-referencing schemas', () => {
  test('changes inside a referenced component are found', () => {
    const paths = getItem({ $ref: '#/components/schemas/Thing' });
    const before = spec({ paths, schemas: { Thing: { type: 'object', properties: { a: { type: 'string' }, b: { type: 'string' } } } } });
    const after = spec({ paths, schemas: { Thing: { type: 'object', properties: { a: { type: 'string' } } } } });
    assert.deepEqual(kinds(findBreakingChanges(before, after)), ['response_property_removed']);
  });

  test('allOf parts are merged', () => {
    const paths = getItem({ allOf: [{ $ref: '#/components/schemas/Base' }, { type: 'object', properties: { extra: { type: 'string' } } }] });
    const before = spec({ paths, schemas: { Base: { type: 'object', properties: { id: { type: 'string' } } } } });
    const after = spec({ paths, schemas: { Base: { type: 'object', properties: {} } } });
    assert.deepEqual(findBreakingChanges(before, after).map((c) => c.detail), ['Response 200: field "id" was removed']);
  });

  test('a self-referencing schema does not loop forever', () => {
    const node = (props) => ({
      type: 'object',
      properties: { ...props, children: { type: 'array', items: { $ref: '#/components/schemas/Node' } } },
    });
    const paths = getItem({ $ref: '#/components/schemas/Node' });
    const before = spec({ paths, schemas: { Node: node({ name: { type: 'string' } }) } });
    const after = spec({ paths, schemas: { Node: node({}) } });
    const details = findBreakingChanges(before, after).map((c) => c.detail);
    assert.ok(details.includes('Response 200: field "name" was removed'));
  });

  test('a $ref that points to itself does not loop forever', () => {
    const broken = spec({ paths: getItem({ $ref: '#/components/schemas/Loop' }), schemas: { Loop: { $ref: '#/components/schemas/Loop' } } });
    assert.deepEqual(findBreakingChanges(broken, structuredClone(broken)), []);
  });

  test('field names that match built-in object names are handled like any other', () => {
    // A naive `name in object` check would think "constructor" still exists.
    const before = spec({ paths: getItem({ type: 'object', properties: { constructor: { type: 'string' } } }) });
    const after = spec({ paths: getItem({ type: 'object', properties: {} }) });
    assert.deepEqual(findBreakingChanges(before, after).map((c) => c.detail), [
      'Response 200: field "constructor" was removed',
    ]);
  });

  test('$refs cannot reach into JavaScript object internals', () => {
    const tricky = spec({ paths: getItem({ $ref: '#/__proto__/constructor' }) });
    assert.deepEqual(findBreakingChanges(tricky, structuredClone(tricky)), []);
  });

  test('missing or malformed sections do not throw', () => {
    assert.deepEqual(findBreakingChanges({}, {}), []);
    assert.deepEqual(findBreakingChanges({ paths: null }, { paths: [] }), []);
    const odd = { openapi: '3.0.3', paths: { '/a': { get: { parameters: 'nope', responses: [] } } } };
    assert.deepEqual(findBreakingChanges(odd, structuredClone(odd)), []);
  });
});

// ---------------------------------------------------------------------------
// The real demo contract (payments-api)
// ---------------------------------------------------------------------------

describe('demo contract: Payments API', () => {
  const load = (name) =>
    parseContract(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'), name);

  test('the demo change (remove refund.reason, require currency) is caught everywhere', () => {
    const changes = findBreakingChanges(load('payments-before.yaml'), load('payments-after.yaml'));
    assert.deepEqual(changes, [
      {
        method: 'GET',
        path: '/payments/{paymentId}/refunds',
        kind: 'response_property_removed',
        detail: 'Response 200: field "reason" in each list item was removed',
        subject: 'response:200|[].reason',
      },
      {
        method: 'POST',
        path: '/refunds',
        kind: 'property_became_required',
        detail: 'Request body: field "currency" is now required',
        subject: 'request-body|currency',
      },
      {
        method: 'POST',
        path: '/refunds',
        kind: 'response_property_removed',
        detail: 'Response 201: field "reason" was removed',
        subject: 'response:201|reason',
      },
      {
        method: 'GET',
        path: '/refunds/{refundId}',
        kind: 'response_property_removed',
        detail: 'Response 200: field "reason" was removed',
        subject: 'response:200|reason',
      },
    ]);
  });

  test('the unchanged contract has no breaking changes', () => {
    assert.deepEqual(findBreakingChanges(load('payments-before.yaml'), load('payments-before.yaml')), []);
  });
});
