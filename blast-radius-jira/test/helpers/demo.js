/**
 * Shared demo data for tests: the registry fixture and the payload the
 * Bitbucket app sends for the demo PR (remove refund.reason, require currency).
 */
import { readFileSync } from 'node:fs';
import { parseRegistryYaml } from '../../src/domain/registry.js';

export const REPOSITORY_UUID = '{e6c572ff-d533-4e21-a645-1d582cccff70}';
export const CHECKOUT_OWNER = '712020:checkout-owner';
export const LEDGER_OWNER = '712020:ledger-owner';

/** The demo registry, parsed and validated. */
export function demoRegistry() {
  const { registry, errors } = parseRegistryYaml(readFileSync(new URL('../fixtures/registry.yaml', import.meta.url), 'utf8'));
  if (!registry) throw new Error(`fixture invalid: ${errors.join('; ')}`);
  return registry;
}

/** The 4 breaking changes of the demo PR, exactly as the Bitbucket app reports them. */
export const DEMO_CHANGES = Object.freeze([
  { method: 'GET', path: '/payments/{paymentId}/refunds', kind: 'response_property_removed', detail: 'Response 200: field "[].reason" was removed', contractFile: 'openapi.yaml' },
  { method: 'POST', path: '/refunds', kind: 'property_became_required', detail: 'Request body: field "currency" is now required', contractFile: 'openapi.yaml' },
  { method: 'POST', path: '/refunds', kind: 'response_property_removed', detail: 'Response 201: field "reason" was removed', contractFile: 'openapi.yaml' },
  { method: 'GET', path: '/refunds/{refundId}', kind: 'response_property_removed', detail: 'Response 200: field "reason" was removed', contractFile: 'openapi.yaml' },
]);

/**
 * A valid web trigger payload; override any field.
 * @param {object} [overrides]
 */
export function demoPayload(overrides = {}) {
  return {
    schemaVersion: 1,
    workspace: '{7bff2d2a-4f70-4b0f-b663-f034cef63341}',
    repository: REPOSITORY_UUID,
    repositoryName: 'vr-codegeist/payments-api',
    pullRequestId: 2,
    pullRequestTitle: 'Simplify refunds: drop reason, require currency',
    sourceBranch: 'remove-refund-reason',
    sourceCommit: 'a1b2c3d4e5f6',
    destinationBranch: 'main',
    contracts: [{ file: 'openapi.yaml', status: 'modified', breakingChangeCount: 4 }],
    breakingChanges: DEMO_CHANGES.map((change) => ({ ...change })),
    totalBreakingChanges: 4,
    ...overrides,
  };
}
