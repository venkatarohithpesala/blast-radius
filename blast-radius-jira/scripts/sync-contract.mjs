/**
 * Copy the OpenAPI contract checker from the Bitbucket app into this app.
 *
 * Both apps must judge "breaking" in exactly the same way: the Bitbucket app
 * in the merge check, this app in the Rovo / MCP tool `check-contract-change`.
 * Forge bundles each app separately, so the code is copied, not shared.
 * The Bitbucket app's copy is the original; test/contract-sync.test.js fails
 * if the copies ever differ.
 *
 * Usage (from blast-radius-jira):  npm run sync:contract
 */
import { cpSync, readdirSync } from 'node:fs';

const from = new URL('../../blast-radius-bitbucket/src/contract/', import.meta.url);
const to = new URL('../src/contract/', import.meta.url);

cpSync(from, to, { recursive: true });
console.log(`Copied ${readdirSync(from).length} files to src/contract/`);
