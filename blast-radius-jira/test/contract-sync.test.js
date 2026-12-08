/**
 * The Jira app carries a copy of the Bitbucket app's OpenAPI contract checker
 * (src/contract/, copied by `npm run sync:contract`). Both apps must call the
 * same changes "breaking", so this test fails if the copies differ.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

const original = new URL('../../blast-radius-bitbucket/src/contract/', import.meta.url);
const copy = new URL('../src/contract/', import.meta.url);

test('src/contract is an exact copy of the Bitbucket app\'s checker (run npm run sync:contract)', () => {
  const files = readdirSync(original).sort();
  assert.deepEqual(readdirSync(copy).sort(), files);
  for (const file of files) {
    assert.equal(readFileSync(new URL(file, copy), 'utf8'), readFileSync(new URL(file, original), 'utf8'), `${file} differs`);
  }
});
