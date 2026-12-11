/**
 * Tests for the Rovo actions / MCP tools: who-consumes, impact-of-change,
 * check-contract-change, draft-migration-note, pending-acknowledgements.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  parseOperationList,
  matchesPattern,
  findApis,
  findTeam,
  whoConsumes,
  impactOfChange,
  checkContractChange,
  draftMigrationNote,
  pendingAcknowledgements,
  acknowledgementAnswer,
} from '../src/rovo/queries.js';
import { createRovoActions, askingAccountId } from '../src/rovo/actions.js';
import { createStores, REGISTRY_KEY } from '../src/storage/stores.js';
import { applyIssueKeys, acknowledge, recordKey } from '../src/domain/pr-record.js';
import { createMemoryKv } from './helpers/memory-kv.js';
import { demoRegistry, demoRecord, REPOSITORY_UUID, CHECKOUT_OWNER, LEDGER_OWNER } from './helpers/demo.js';
import { SAMPLE_REPOSITORY_UUID } from '../src/demo/sample-data.js';

const NOW = new Date('2026-12-07T10:00:00Z');
const spec = (name) => readFileSync(new URL(`../../blast-radius-bitbucket/test/fixtures/${name}`, import.meta.url), 'utf8');
const BEFORE = spec('payments-before.yaml');
/** Operations (method + path) in the demo payments spec. */
const OPERATIONS_IN_FIXTURE = 7;
const AFTER = spec('payments-after.yaml');

/** The demo PR #2 record with its work items (CHK-1, LED-1, PAY-1). */
function demoPrRecord() {
  return applyIssueKeys(demoRecord(), [
    { consumerId: null, issueKey: 'PAY-1', issueId: '1' },
    { consumerId: 'checkout', issueKey: 'CHK-1', issueId: '2' },
    { consumerId: 'ledger', issueKey: 'LED-1', issueId: '3' },
  ], NOW);
}

describe('reading what people type', () => {
  test('operation lists: commas, new lines, bare paths; nonsense reported', () => {
    const { patterns, invalid } = parseOperationList('POST /refunds, get /refunds/{id}\n/payments; refunds please');
    assert.deepEqual(patterns, [
      { method: 'POST', path: '/refunds' },
      { method: 'GET', path: '/refunds/{id}' },
      { method: null, path: '/payments' },
    ]);
    assert.deepEqual(invalid, ['refunds please']);
    assert.deepEqual(parseOperationList(undefined), { patterns: [], invalid: [] });
    assert.deepEqual(parseOperationList(['POST /refunds', 7]).patterns, [{ method: 'POST', path: '/refunds' }]);
    assert.deepEqual(parseOperationList('["POST /refunds", "GET /refunds/{id}"]').patterns.length, 2);
  });

  test('path parameters match whatever their names; a bare path matches every method', () => {
    assert.ok(matchesPattern({ method: 'GET', path: '/refunds/{id}' }, { method: 'GET', path: '/refunds/{refundId}' }));
    assert.ok(!matchesPattern({ method: 'POST', path: '/refunds/{id}' }, { method: 'GET', path: '/refunds/{refundId}' }));
    assert.ok(matchesPattern({ method: null, path: '/payments' }, { method: 'POST', path: '/payments' }));
    assert.ok(!matchesPattern({ method: null, path: '/payments' }, { method: 'GET', path: '/payments/{paymentId}' }));
  });

  test('APIs and teams are found by id, name, repository or space key, any case', () => {
    const registry = demoRegistry();
    for (const text of ['payments-api', 'Payments API', 'vr-codegeist/payments-api', 'payments', '']) {
      assert.equal(findApis(registry, text).length, 1, text);
    }
    assert.equal(findApis(registry, 'billing').length, 0);
    for (const text of ['ledger', 'Ledger', 'LED', 'led']) assert.equal(findTeam(registry, text)?.id, 'ledger', text);
    assert.equal(findTeam(registry, 'nobody'), null);
  });
});

describe('who-consumes', () => {
  test('names the teams that use an operation', () => {
    const answer = whoConsumes(demoRegistry(), { operation: 'POST /refunds' });
    assert.deepEqual(answer.consumers, [{ team: 'Checkout', project: 'CHK', operations: ['POST /refunds'] }]);
    assert.equal(answer.summary, '1 team uses POST /refunds of Payments API: Checkout (CHK).');
    // Owners' account ids never appear in answers (they can be shown in chats and coding tools).
    assert.ok(!JSON.stringify(answer).includes(CHECKOUT_OWNER));
  });

  test('accepts the forms AI clients send: a JSON list, quotes or backticks', () => {
    for (const operation of ['["POST /refunds"]', '"POST /refunds"', '`POST /refunds`', '[POST /refunds]']) {
      assert.equal(whoConsumes(demoRegistry(), { operation }).summary, '1 team uses POST /refunds of Payments API: Checkout (CHK).', operation);
    }
  });

  test('a bare path covers every method on it', () => {
    const answer = whoConsumes(demoRegistry(), { operation: '/payments' });
    assert.deepEqual(answer.consumers.map((c) => `${c.team}:${c.operations}`), ['Checkout:POST /payments', 'Ledger:GET /payments']);
  });

  test('nobody using it, unknown API, or unclear input: a helpful answer, not a crash', () => {
    assert.match(whoConsumes(demoRegistry(), { operation: 'DELETE /refunds/{id}' }).summary, /^No registered team uses/);
    assert.match(whoConsumes(demoRegistry(), { operation: 'POST /refunds', api: 'billing' }).error, /Registered APIs: Payments API \(payments-api\)/);
    assert.match(whoConsumes(demoRegistry(), { operation: 'refunds' }).error, /Give one operation/);
    assert.match(whoConsumes({ apis: [], consumers: [] }, { operation: 'GET /x' }).error, /No APIs are registered/);
  });
});

describe('impact-of-change', () => {
  test('affected teams per operation, plus pull requests already changing them', () => {
    const answer = impactOfChange(demoRegistry(), [demoPrRecord()], { operations: 'POST /refunds, GET /refunds/{id}' });
    assert.deepEqual(answer.affectedTeams.map((t) => `${t.team}:${t.operations.join('|')}`), [
      'Checkout:POST /refunds',
      'Ledger:GET /refunds/{refundId}',
    ]);
    assert.equal(answer.openPullRequests.length, 1);
    const [pr] = answer.openPullRequests;
    assert.equal(pr.id, 2);
    assert.equal(pr.checkResult, 'blocked');
    assert.deepEqual(pr.operationsTouched, ['POST /refunds', 'GET /refunds/{refundId}']);
    assert.deepEqual(pr.teams, [
      { team: 'Checkout', workItem: 'CHK-1', acknowledged: false },
      { team: 'Ledger', workItem: 'LED-1', acknowledged: false },
    ]);
    assert.match(answer.summary, /Checkout \(CHK\), Ledger \(LED\) would be affected.*Already in progress: PR #2/);
  });

  test('operations nobody uses: says so; unclear entries are listed', () => {
    const answer = impactOfChange(demoRegistry(), [], { operations: 'DELETE /payments/{id}, hmm' });
    assert.deepEqual(answer.affectedTeams, []);
    assert.deepEqual(answer.notUnderstood, ['hmm']);
    assert.match(answer.summary, /no registered team uses them/);
    assert.match(impactOfChange(demoRegistry(), [], { operations: '' }).error, /Give the operations/);
  });
});

describe('check-contract-change', () => {
  test('gives exactly the answer the PR check gives for the demo change', () => {
    const answer = checkContractChange(demoRegistry(), { beforeSpec: BEFORE, afterSpec: AFTER });
    assert.equal(answer.totalBreakingChanges, 4);
    assert.deepEqual(answer.affectedTeams.map((t) => `${t.team}:${t.changes.length}`), ['Checkout:2', 'Ledger:2']);
    assert.ok(answer.breakingChanges.some((c) => c.operation === 'POST /refunds' && /"currency" is now required/.test(c.detail)));
    assert.match(answer.verdictPreview, /blocked until Checkout and Ledger acknowledge/);
  });

  test('no breaking changes: the check will pass', () => {
    const answer = checkContractChange(demoRegistry(), { beforeSpec: BEFORE, afterSpec: BEFORE });
    assert.equal(answer.totalBreakingChanges, 0);
    assert.match(answer.summary, /^No breaking changes found\. Compared \d+ operations before and \d+ after\.$/);
  });

  test('says what it compared, so a shortened file is easy to spot', () => {
    const answer = checkContractChange(demoRegistry(), { beforeSpec: BEFORE, afterSpec: AFTER });
    assert.equal(answer.compared.operationsBefore, OPERATIONS_IN_FIXTURE);
    assert.equal(answer.compared.operationsAfter, OPERATIONS_IN_FIXTURE);
    assert.ok(answer.compared.operations.includes('GET /payments/{paymentId}/refunds'));
    assert.ok(answer.summary.endsWith(`Compared ${OPERATIONS_IN_FIXTURE} operations before and ${OPERATIONS_IN_FIXTURE} after.`));

    // An AI client that drops the refunds-list endpoint from both files: the counts show it.
    const shorten = (text) => {
      const start = text.indexOf('  /payments/{paymentId}/refunds:\n');
      const end = text.indexOf('  /refunds:\n');
      assert.ok(start > 0 && end > start, 'fixture layout changed');
      return text.slice(0, start) + text.slice(end);
    };
    const shortened = checkContractChange(demoRegistry(), { beforeSpec: shorten(BEFORE), afterSpec: shorten(AFTER) });
    assert.equal(shortened.compared.operationsBefore, OPERATIONS_IN_FIXTURE - 1);
    assert.equal(shortened.totalBreakingChanges, 3);
  });

  test('an API that is not registered: still lists breaking changes, explains who to ask', () => {
    const answer = checkContractChange({ apis: [], consumers: [] }, { beforeSpec: BEFORE, afterSpec: AFTER });
    assert.equal(answer.totalBreakingChanges, 4);
    assert.equal(answer.api, null);
    assert.match(answer.verdictPreview, /not registered/);
  });

  test('bad specs and missing input are explained', () => {
    assert.match(checkContractChange(demoRegistry(), { beforeSpec: BEFORE }).error, /before and after/);
    assert.match(checkContractChange(demoRegistry(), { beforeSpec: 'a: [', afterSpec: AFTER }).error, /could not be read/);
    assert.match(checkContractChange(demoRegistry(), { beforeSpec: 'swagger: "2.0"', afterSpec: AFTER }).error, /could not be read/);
  });

  test('with several APIs registered, asks which one', () => {
    const registry = demoRegistry();
    registry.apis.push({ ...registry.apis[0], id: 'payments-v2', name: 'Payments API v2', contractFile: 'v2/openapi.yaml' });
    assert.match(checkContractChange(registry, { beforeSpec: BEFORE, afterSpec: AFTER }).error, /Several APIs/);
    assert.equal(checkContractChange(registry, { beforeSpec: BEFORE, afterSpec: AFTER, api: 'payments-api' }).totalBreakingChanges, 4);
  });
});

describe('draft-migration-note', () => {
  test('the facts and a ready-to-send draft for the team', () => {
    const answer = draftMigrationNote(demoRegistry(), [demoPrRecord()], { team: 'Ledger' });
    assert.equal(answer.workItem, 'LED-1');
    assert.equal(answer.providerWorkItem, 'PAY-1');
    assert.equal(answer.acknowledged, false);
    assert.deepEqual(answer.changes.map((c) => c.operation).sort(), ['GET /payments/{paymentId}/refunds', 'GET /refunds/{refundId}']);
    assert.match(answer.draft, /^Heads-up: Payments API change affects Ledger/);
    assert.match(answer.draft, /acknowledge in the Blast Radius panel on LED-1/);
    assert.match(answer.draft, /https:\/\/bitbucket\.org\/vr-codegeist\/payments-api\/pull-requests\/2/);
    assert.equal(answer.acknowledgedOn, null);
  });

  test('a sample pull request (Try it tab) gets a description instead of a missing link', () => {
    const sample = { ...demoPrRecord(), repository: SAMPLE_REPOSITORY_UUID };
    const answer = draftMigrationNote(demoRegistry(), [sample], { team: 'Ledger' });
    assert.doesNotMatch(answer.draft, /null/);
    assert.match(answer.draft, /Pull request: vr-codegeist\/payments-api PR #2 \(a sample pull request/);
  });

  test('a team that already acknowledged is not asked again', () => {
    const acked = acknowledge(demoPrRecord(), 'ledger', LEDGER_OWNER, NOW).record;
    const answer = draftMigrationNote(demoRegistry(), [acked], { team: 'Ledger' });
    assert.equal(answer.acknowledged, true);
    assert.equal(answer.acknowledgedOn, NOW.toISOString());
    assert.match(answer.draft, /Ledger acknowledged these changes on 2026-12-07 \(in LED-1\); nothing else is needed/);
    assert.doesNotMatch(answer.draft, /pull request is blocked/);
  });

  test('a specific PR can be asked for ("#2" or 2); a PR that does not affect the team is explained', () => {
    assert.equal(draftMigrationNote(demoRegistry(), [demoPrRecord()], { team: 'CHK', pullRequestId: '#2' }).pullRequest.id, 2);
    assert.match(draftMigrationNote(demoRegistry(), [demoPrRecord()], { team: 'CHK', pullRequestId: 9 }).error, /#9 does not affect Checkout/);
    assert.match(draftMigrationNote(demoRegistry(), [], { team: 'Ledger' }).error, /No pull request/);
    assert.match(draftMigrationNote(demoRegistry(), [], { team: 'Billing' }).error, /Registered teams: Checkout, Ledger/);
  });
});

describe('pending-acknowledgements', () => {
  test('for the asking owner: every team they own; disappears once acknowledged', () => {
    const records = [demoPrRecord()];
    const mine = pendingAcknowledgements(demoRegistry(), records, { accountId: CHECKOUT_OWNER });
    assert.deepEqual(mine.items.map((i) => `${i.team}:${i.workItem}:${i.pullRequest.id}`), ['Checkout:CHK-1:2']);
    assert.equal(mine.summary, '1 acknowledgement waiting: Checkout for PR #2 (CHK-1).');

    const acked = acknowledge(records[0], 'checkout', CHECKOUT_OWNER, NOW).record;
    assert.match(pendingAcknowledgements(demoRegistry(), [acked], { accountId: CHECKOUT_OWNER }).summary, /^Nothing to acknowledge for Checkout/);
  });

  test('for a named team, whoever asks; someone owning no team is told so', () => {
    assert.equal(pendingAcknowledgements(demoRegistry(), [demoPrRecord()], { team: 'ledger', accountId: null }).items.length, 1);
    assert.match(pendingAcknowledgements(demoRegistry(), [demoPrRecord()], { accountId: '712020:nobody' }).summary, /not registered as the owner/);
    assert.match(pendingAcknowledgements(demoRegistry(), [], { team: 'Billing', accountId: null }).error, /No registered team/);
  });
});

describe('actions (what Rovo and MCP clients call)', () => {
  async function setup() {
    const kv = createMemoryKv({ [REGISTRY_KEY]: demoRegistry() });
    const stores = createStores(kv);
    await stores.saveRecord(demoPrRecord());
    const lines = [];
    const logger = { info: (event, f) => lines.push({ event, ...f }), error: (event, f) => lines.push({ event, ...f }) };
    return { actions: createRovoActions({ stores, logger, clock: () => 0 }), kv, lines };
  }

  test('each action answers from storage', async () => {
    const { actions } = await setup();
    assert.equal((await actions.whoConsumes({ operation: 'POST /refunds' })).consumers.length, 1);
    assert.equal((await actions.impactOfChange({ operations: 'POST /refunds' })).openPullRequests.length, 1);
    assert.equal((await actions.checkContractChange({ beforeSpec: BEFORE, afterSpec: AFTER })).totalBreakingChanges, 4);
    assert.equal((await actions.draftMigrationNote({ team: 'Checkout' })).workItem, 'CHK-1');
  });

  test('"what do I need to acknowledge?" uses the signed-in user from the context, not an input', async () => {
    const { actions } = await setup();
    const fromContext = await actions.pendingAcknowledgements({ context: { accountId: LEDGER_OWNER } }, {});
    assert.deepEqual(fromContext.items.map((i) => i.team), ['Ledger']);
    // An input called accountId is ignored.
    const spoofed = await actions.pendingAcknowledgements({ accountId: CHECKOUT_OWNER, context: { accountId: LEDGER_OWNER } }, {});
    assert.deepEqual(spoofed.items.map((i) => i.team), ['Ledger']);
  });

  test('the account id is read from either documented place', () => {
    assert.equal(askingAccountId({ context: { accountId: 'a' } }, {}), 'a');
    assert.equal(askingAccountId({}, { principal: { accountId: 'b' } }), 'b');
    assert.equal(askingAccountId({ accountId: 'spoof' }, {}), null);
  });

  test('logs sizes, never content; a storage failure becomes a polite answer', async () => {
    const { actions, kv, lines } = await setup();
    await actions.checkContractChange({ beforeSpec: BEFORE, afterSpec: AFTER, context: { cloudId: 'x' } });
    const logged = lines.find((l) => l.event === 'rovo.action');
    assert.deepEqual(logged.inputSizes, { beforeSpec: BEFORE.length, afterSpec: AFTER.length });
    assert.ok(!JSON.stringify(lines).includes('openapi:'), 'spec content is never logged');

    kv.data.set(REGISTRY_KEY, { apis: 'broken' });
    const answer = await actions.whoConsumes({ operation: 'POST /refunds' });
    assert.match(answer.error, /could not answer/);
    assert.ok(lines.some((l) => l.event === 'rovo.action_failed'));
  });
});

describe('listing records', () => {
  test('pages through all PR records, newest first, skipping damaged ones', async () => {
    const kv = createMemoryKv({ 'pr:broken:1': { nonsense: true }, registry: {} });
    const stores = createStores(kv);
    for (let id = 1; id <= 230; id += 1) {
      const record = demoRecord({ pullRequestId: id }, new Date(Date.UTC(2026, 11, 1, 0, id)));
      await stores.saveRecord(record);
    }
    const records = await stores.listRecords();
    assert.equal(records.length, 230);
    assert.equal(records[0].pullRequestId, 230, 'newest first');
    const limited = await stores.listRecords(50);
    assert.equal(limited.length, 50);
    assert.equal(limited[0].pullRequestId, limited.reduce((max, r) => Math.max(max, r.pullRequestId), 0), 'newest first after cutting');
    assert.ok(kv.data.has(recordKey(REPOSITORY_UUID, 230)));
  });
});

describe('acknowledgement answer', () => {
  test('once every team has acknowledged: Rerun for a real PR, the Try it tab for a sample', () => {
    const both = (record) =>
      acknowledge(acknowledge(record, 'checkout', CHECKOUT_OWNER, NOW).record, 'ledger', LEDGER_OWNER, NOW).record;

    const real = acknowledgementAnswer(both(demoPrRecord()), 'ledger', 'LED-1', true);
    assert.match(real.summary, /Rerun in Bitbucket/);

    const sample = acknowledgementAnswer(both({ ...demoPrRecord(), repository: SAMPLE_REPOSITORY_UUID }), 'ledger', 'LED-1', true);
    assert.match(sample.summary, /Refresh on the Try it tab/);
    assert.doesNotMatch(sample.summary, /Bitbucket/);
  });
});
