// @ts-check
/**
 * The sample used by the admin page's "Try it" tab: a small Payments API, two
 * teams that use it, and ready-made edits to its contract.
 *
 * Why it exists: someone evaluating Blast Radius on a fresh Jira site has no
 * Bitbucket repository, no registry and no teams. The sample lets them see the
 * whole flow in a few minutes, running the real engine on edits they make.
 *
 * Everything here is synthetic. The sample is kept apart from real data:
 *   - its registry entries use reserved ids (SAMPLE_API_ID, SAMPLE_CONSUMER_IDS),
 *     so they can be added next to a real registry and removed again cleanly;
 *   - its pull requests use a reserved repository UUID (SAMPLE_REPOSITORY_UUID)
 *     that no real Bitbucket repository has, so isSampleRecord() is exact;
 *   - its names say "(sample)", so nobody mistakes it for a real team.
 *
 * Pure data and pure functions: no storage, no Jira calls; fully unit tested.
 */
import { validateRegistry } from '../domain/registry.js';

/** Registry id of the sample API. */
export const SAMPLE_API_ID = 'sample-payments-api';
/** Registry ids of the two sample teams. */
export const SAMPLE_CONSUMER_IDS = Object.freeze(['sample-checkout', 'sample-ledger']);
/** The "Bitbucket repository" the sample API lives in. It doesn't exist; it only names the sample. */
export const SAMPLE_REPOSITORY = 'blast-radius-sample/payments-api';
/** Contract file path inside that repository. */
export const SAMPLE_CONTRACT_FILE = 'openapi.yaml';
/**
 * Reserved UUIDs for sample pull requests. Bitbucket's UUIDs are random
 * (version 4), so a real repository will not have these.
 */
export const SAMPLE_REPOSITORY_UUID = '{5a3b1e00-0000-4000-8000-000000000001}';
export const SAMPLE_WORKSPACE_UUID = '{5a3b1e00-0000-4000-8000-000000000000}';

/**
 * Is this PR record from the "Try it" tab? Sample records have no real pull
 * request page, so links to Bitbucket are left out for them.
 * @param {{ repository: string }} record
 */
export function isSampleRecord(record) {
  return record.repository === SAMPLE_REPOSITORY_UUID;
}

/**
 * The sample API's contract before any change: a small but realistic OpenAPI
 * file. Checkout uses payments and refunds; Ledger reads payments and refunds.
 */
export const SAMPLE_CONTRACT = `openapi: 3.0.3
info:
  title: Payments API (sample)
  version: 1.0.0
paths:
  /payments:
    post:
      summary: Take a payment
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/NewPayment'
      responses:
        '201':
          description: Payment taken
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Payment'
  /payments/{paymentId}:
    get:
      summary: Get a payment
      parameters:
        - name: paymentId
          in: path
          required: true
          schema:
            type: string
      responses:
        '200':
          description: The payment
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Payment'
  /refunds:
    post:
      summary: Refund a payment
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/NewRefund'
      responses:
        '201':
          description: Refund created
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Refund'
  /refunds/{refundId}:
    get:
      summary: Get a refund
      parameters:
        - name: refundId
          in: path
          required: true
          schema:
            type: string
      responses:
        '200':
          description: The refund
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Refund'
components:
  schemas:
    NewPayment:
      type: object
      required: [amount, currency]
      properties:
        amount:
          type: integer
        currency:
          type: string
        description:
          type: string
    Payment:
      type: object
      required: [id, amount, currency, status]
      properties:
        id:
          type: string
        amount:
          type: integer
        currency:
          type: string
        status:
          type: string
          enum: [pending, succeeded, failed]
    NewRefund:
      type: object
      required: [paymentId]
      properties:
        paymentId:
          type: string
        amount:
          type: integer
        reason:
          type: string
    Refund:
      type: object
      required: [id, paymentId, amount]
      properties:
        id:
          type: string
        paymentId:
          type: string
        amount:
          type: integer
        reason:
          type: string
`;

/**
 * Ready-made edits, so trying it takes one click. Each one is an exact text
 * replacement on SAMPLE_CONTRACT (tests check that each one applies and finds
 * what it says). The person can also edit the contract freely.
 * @type {ReadonlyArray<{ id: string, label: string, title: string, description: string, find: string, replace: string }>}
 */
export const SAMPLE_EDITS = Object.freeze([
  {
    id: 'remove-refund-reason',
    label: 'Remove a response field',
    title: 'Stop returning the refund reason',
    description: 'Refunds no longer return "reason". Checkout and Ledger both read refunds, so both are affected.',
    find: `    Refund:
      type: object
      required: [id, paymentId, amount]
      properties:
        id:
          type: string
        paymentId:
          type: string
        amount:
          type: integer
        reason:
          type: string
`,
    replace: `    Refund:
      type: object
      required: [id, paymentId, amount]
      properties:
        id:
          type: string
        paymentId:
          type: string
        amount:
          type: integer
`,
  },
  {
    id: 'require-customer-id',
    label: 'Require a new request field',
    title: 'Require customerId when taking a payment',
    description: 'Taking a payment now needs "customerId". Only Checkout takes payments, so only Checkout is affected.',
    find: `    NewPayment:
      type: object
      required: [amount, currency]
      properties:
        amount:
          type: integer
        currency:
          type: string
`,
    replace: `    NewPayment:
      type: object
      required: [amount, currency, customerId]
      properties:
        amount:
          type: integer
        currency:
          type: string
        customerId:
          type: string
`,
  },
  {
    id: 'remove-get-refund',
    label: 'Remove an endpoint',
    title: 'Retire GET /refunds/{refundId}',
    description: 'The "get a refund" endpoint is removed. Only Ledger calls it, so only Ledger is affected.',
    find: `  /refunds/{refundId}:
    get:
      summary: Get a refund
      parameters:
        - name: refundId
          in: path
          required: true
          schema:
            type: string
      responses:
        '200':
          description: The refund
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Refund'
`,
    replace: '',
  },
  {
    id: 'add-optional-field',
    label: 'Safe change',
    title: 'Add an optional receipt URL to payments',
    description: 'Payments gain an optional "receiptUrl". Nothing breaks, so the check passes with no work items.',
    find: `        status:
          type: string
          enum: [pending, succeeded, failed]
`,
    replace: `        status:
          type: string
          enum: [pending, succeeded, failed]
        receiptUrl:
          type: string
`,
  },
]);

/**
 * The contract after one of the ready-made edits.
 * @param {string} editId
 * @returns {string | null}  null if there is no such edit.
 */
export function applySampleEdit(editId) {
  const edit = SAMPLE_EDITS.find((e) => e.id === editId);
  if (!edit || !SAMPLE_CONTRACT.includes(edit.find)) return null;
  return SAMPLE_CONTRACT.replace(edit.find, edit.replace);
}

/**
 * The sample's registry entries. Both teams work in the chosen space and are
 * owned by the person trying it, so they can acknowledge as either team.
 * @param {string} projectKey      Jira space key, e.g. "KAN".
 * @param {string} ownerAccountId  The person trying it.
 */
export function sampleRegistryEntries(projectKey, ownerAccountId) {
  return {
    api: {
      id: SAMPLE_API_ID,
      name: 'Payments API (sample)',
      repository: SAMPLE_REPOSITORY,
      contractFile: SAMPLE_CONTRACT_FILE,
      providerProject: projectKey,
    },
    consumers: [
      {
        id: SAMPLE_CONSUMER_IDS[0],
        team: 'Checkout (sample)',
        project: projectKey,
        owner: ownerAccountId,
        uses: [
          {
            api: SAMPLE_API_ID,
            operations: ['POST /payments', 'GET /payments/{paymentId}', 'POST /refunds'],
          },
        ],
      },
      {
        id: SAMPLE_CONSUMER_IDS[1],
        team: 'Ledger (sample)',
        project: projectKey,
        owner: ownerAccountId,
        uses: [{ api: SAMPLE_API_ID, operations: ['GET /payments/{paymentId}', 'GET /refunds/{refundId}'] }],
      },
    ],
  };
}

/** @typedef {import('../domain/registry.js').Registry} Registry */

/**
 * Does the registry contain the sample? Returns the sample's space, or null.
 * @param {Registry} registry
 * @returns {string | null}
 */
export function sampleSpace(registry) {
  return registry.apis.find((api) => api.id === SAMPLE_API_ID)?.providerProject ?? null;
}

/**
 * The registry without the sample: real entries are left exactly as they were.
 * @param {Registry} registry
 * @returns {Registry}
 */
export function withoutSample(registry) {
  return {
    ...registry,
    apis: registry.apis.filter((api) => api.id !== SAMPLE_API_ID),
    consumers: registry.consumers.filter((consumer) => !SAMPLE_CONSUMER_IDS.includes(consumer.id)),
  };
}

/**
 * The registry with the sample added (or moved to a new space), validated by
 * the same rules as an admin's own registry.
 * @param {Registry} registry
 * @param {string} projectKey
 * @param {string} ownerAccountId
 * @returns {{ registry: Registry, errors: [] } | { registry: null, errors: string[] }}
 */
export function withSample(registry, projectKey, ownerAccountId) {
  const base = withoutSample(registry);
  const sample = sampleRegistryEntries(projectKey, ownerAccountId);
  // Same validation as an admin's own registry (limits, ids, space keys).
  const result = validateRegistry({ ...base, apis: [...base.apis, sample.api], consumers: [...base.consumers, ...sample.consumers] });
  return result.registry ? { registry: result.registry, errors: [] } : { registry: null, errors: result.errors };
}
