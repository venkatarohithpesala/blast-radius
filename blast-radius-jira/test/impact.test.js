/**
 * Tests for the impact engine and payload validation.
 * Run with:  npm test
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { findAffectedTeams } from '../src/domain/impact.js';
import { validatePayload, MAX_BREAKING_CHANGES } from '../src/domain/payload.js';
import { demoRegistry, demoPayload, DEMO_CHANGES } from './helpers/demo.js';

const REPO = 'vr-codegeist/payments-api';

describe('findAffectedTeams', () => {
  test('demo PR: Checkout and Ledger are each affected by exactly their 2 changes', () => {
    const impact = findAffectedTeams(demoRegistry(), REPO, [...DEMO_CHANGES]);

    assert.deepEqual(impact.apis.map((api) => api.id), ['payments-api']);
    assert.deepEqual(impact.unregisteredFiles, []);
    assert.deepEqual(
      impact.affected.map(({ consumer, changes }) => [consumer.team, changes.map((c) => `${c.method} ${c.path}: ${c.kind}`)]),
      [
        ['Checkout', ['POST /refunds: property_became_required', 'POST /refunds: response_property_removed']],
        ['Ledger', ['GET /refunds/{refundId}: response_property_removed', 'GET /payments/{paymentId}/refunds: response_property_removed']],
      ],
    );
  });

  test('a change nobody uses affects nobody', () => {
    const change = { method: 'DELETE', path: '/payments/{paymentId}', kind: 'operation_removed', detail: 'd', contractFile: 'openapi.yaml' };
    const impact = findAffectedTeams(demoRegistry(), REPO, [change]);
    assert.deepEqual(impact.affected, []);
    assert.deepEqual(impact.apis.map((api) => api.id), ['payments-api']);
  });

  test('path parameter names and repository case do not matter', () => {
    const change = { method: 'GET', path: '/refunds/{id}', kind: 'response_property_removed', detail: 'd', contractFile: 'openapi.yaml' };
    const impact = findAffectedTeams(demoRegistry(), 'VR-Codegeist/Payments-API', [change]);
    assert.deepEqual(impact.affected.map((a) => a.consumer.team), ['Ledger']);
  });

  test('changes in an unregistered repository or file are reported, not matched', () => {
    const otherRepo = findAffectedTeams(demoRegistry(), 'vr-codegeist/other', [...DEMO_CHANGES]);
    assert.deepEqual(otherRepo.affected, []);
    assert.deepEqual(otherRepo.unregisteredFiles, ['openapi.yaml']);

    const otherFile = findAffectedTeams(demoRegistry(), REPO, [{ ...DEMO_CHANGES[1], contractFile: 'api/v2/openapi.yaml' }]);
    assert.deepEqual(otherFile.affected, []);
    assert.deepEqual(otherFile.unregisteredFiles, ['api/v2/openapi.yaml']);
  });

  test('an empty registry affects nobody', () => {
    const impact = findAffectedTeams({ apis: [], consumers: [] }, REPO, [...DEMO_CHANGES]);
    assert.deepEqual(impact.affected, []);
    assert.deepEqual(impact.unregisteredFiles, ['openapi.yaml']);
  });
});

describe('validatePayload', () => {
  test('accepts the demo payload and lower-cases the repository name', () => {
    const { payload, errors } = validatePayload(demoPayload({ repositoryName: 'VR-Codegeist/Payments-API' }));
    assert.deepEqual(errors, []);
    assert.equal(payload?.repositoryName, 'vr-codegeist/payments-api');
    assert.equal(payload?.breakingChanges.length, 4);
  });

  test('cuts long optional text instead of rejecting', () => {
    const { payload } = validatePayload(demoPayload({ pullRequestTitle: 'x'.repeat(1000), sourceBranch: undefined }));
    assert.equal(payload?.pullRequestTitle.length, 255);
    assert.equal(payload?.sourceBranch, '');
  });

  test('rejects anything malformed, listing every problem', () => {
    const cases = [
      [null, /JSON object/],
      [demoPayload({ schemaVersion: 2 }), /schemaVersion must be 1/],
      [demoPayload({ repository: 'e6c572ff' }), /repository is missing or invalid/],
      [demoPayload({ repositoryName: 'no-slash' }), /repositoryName/],
      [demoPayload({ pullRequestId: '2' }), /pullRequestId/],
      [demoPayload({ sourceCommit: 'not-hex!' }), /sourceCommit/],
      [demoPayload({ contracts: [{ file: 'o.yaml', status: 'renamed', breakingChangeCount: 1 }] }), /contracts\[0\]\.status/],
      [demoPayload({ breakingChanges: [{ ...DEMO_CHANGES[0], method: 'FETCH' }] }), /breakingChanges\[0\] has an invalid method/],
      [demoPayload({ breakingChanges: [{ ...DEMO_CHANGES[0], kind: 'DROP TABLE' }] }), /breakingChanges\[0\]\.kind/],
      [demoPayload({ breakingChanges: [{ ...DEMO_CHANGES[0], detail: 'x'.repeat(501) }] }), /detail/],
      [demoPayload({ breakingChanges: Array(MAX_BREAKING_CHANGES + 1).fill(DEMO_CHANGES[0]) }), /more than 100/],
      [demoPayload({ totalBreakingChanges: 1 }), /totalBreakingChanges/],
    ];
    for (const [input, pattern] of cases) {
      const { payload, errors } = validatePayload(input);
      assert.equal(payload, null);
      assert.ok(errors.some((error) => pattern.test(error)), `expected ${pattern} in: ${errors.join('; ')}`);
    }
  });
});
