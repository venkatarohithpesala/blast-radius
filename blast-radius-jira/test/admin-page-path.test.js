import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adminPagePath } from '../src/frontend/admin-page-path.js';

const APP = '3679d6b1-9cc7-4d78-8288-187c260d1d20';
const ENV = '0dea25e1-f394-4abd-9c59-305c0dec1d80';

test('the admin page path comes from the module localId', () => {
  assert.equal(
    adminPagePath(`ari:cloud:ecosystem::extension/${APP}/${ENV}/static/blast-radius-dashboard`),
    `/jira/settings/apps/${APP}/${ENV}`,
  );
});

test('no path (so no button) when the localId has another shape', () => {
  assert.equal(adminPagePath(undefined), null);
  assert.equal(adminPagePath(''), null);
  assert.equal(adminPagePath('ari:cloud:ecosystem::extension/not-an-id/static/x'), null);
});
