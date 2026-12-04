/**
 * Tests for the admin page actions: load, preview (Check) and save.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { createAdminActions, summariseRegistry } from '../src/registry-admin/admin-actions.js';
import { createStores, REGISTRY_KEY } from '../src/storage/stores.js';
import { createMemoryKv } from './helpers/memory-kv.js';
import { demoRegistry, CHECKOUT_OWNER } from './helpers/demo.js';

const FIXTURE_YAML = readFileSync(new URL('./fixtures/registry.yaml', import.meta.url), 'utf8');

function setup(initial = {}) {
  const kv = createMemoryKv(initial);
  return { kv, actions: createAdminActions({ stores: createStores(kv) }) };
}

describe('summariseRegistry', () => {
  test('counts consumer teams per API and flattens operations per team', () => {
    const summary = summariseRegistry(demoRegistry());
    assert.equal(summary.apis.length, 1);
    assert.equal(summary.apis[0].id, 'payments-api');
    assert.equal(summary.apis[0].consumerCount, 2);

    const checkout = summary.consumers.find((c) => c.id === 'checkout');
    assert.ok(checkout);
    assert.equal(checkout.owner, CHECKOUT_OWNER);
    assert.deepEqual(checkout.apis, ['Payments API']);
    assert.ok(checkout.operations.includes('POST /refunds'));
  });
});

describe('admin actions', () => {
  test('load on a fresh install returns an empty registry that can be edited', async () => {
    const { actions } = setup();
    const { summary, yaml } = await actions.load();
    assert.deepEqual(summary, { apis: [], consumers: [] });
    assert.equal(typeof yaml, 'string');
  });

  test('preview validates without saving', async () => {
    const { kv, actions } = setup();
    const result = await actions.preview(FIXTURE_YAML);
    assert.equal(result.ok, true);
    assert.equal(result.summary?.consumers.length, 2);
    assert.equal(kv.data.has(REGISTRY_KEY), false, 'preview must not write');
  });

  test('preview reports problems for invalid YAML', async () => {
    const { actions } = setup();
    const result = await actions.preview('apis: [this is: not valid');
    assert.equal(result.ok, false);
    assert.equal(result.summary, null);
    assert.ok(result.errors.length > 0);
  });

  test('a non-string payload is rejected, not crashed on', async () => {
    const { actions } = setup();
    for (const bad of [undefined, null, 42, { apis: [] }]) {
      const result = await actions.save(bad);
      assert.equal(result.ok, false, `accepted ${JSON.stringify(bad)}`);
    }
  });

  test('save stores a valid registry, and load returns it', async () => {
    const { actions } = setup();
    const saved = await actions.save(FIXTURE_YAML);
    assert.equal(saved.ok, true);

    const { summary, yaml } = await actions.load();
    assert.deepEqual(summary, saved.summary);
    // The YAML from load is itself valid, so an admin can edit and re-save it.
    assert.equal((await actions.preview(yaml)).ok, true);
  });

  test('an invalid save leaves the current registry untouched', async () => {
    const { kv, actions } = setup({ [REGISTRY_KEY]: demoRegistry() });
    const before = structuredClone(kv.data.get(REGISTRY_KEY));

    const result = await actions.save('apis:\n  - id: x\n');
    assert.equal(result.ok, false);
    assert.ok(result.errors.length > 0);
    assert.deepEqual(kv.data.get(REGISTRY_KEY), before);
  });
});
