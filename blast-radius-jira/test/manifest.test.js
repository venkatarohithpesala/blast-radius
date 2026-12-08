// Keeps manifest.yml, the Rovo entry points and the skill file in step, so a
// typo shows up here instead of as a silently broken tool in Rovo or MCP.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { parse } from 'yaml';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const manifest = parse(read('manifest.yml'));
const modules = manifest.modules;
const actionKeys = modules.action.map((a) => a.key).sort();
/** The only action allowed to change data; it is never offered to MCP clients. */
const CHANGING_ACTIONS = ['acknowledge-change'];
const readOnlyKeys = actionKeys.filter((key) => !CHANGING_ACTIONS.includes(key));

test('every action points to an exported Rovo handler; only acknowledge-change changes data', async () => {
  const rovo = await import('../src/rovo.js');
  const functions = new Map(modules.function.map((f) => [f.key, f.handler]));
  for (const action of modules.action) {
    assert.equal(action.actionVerb, CHANGING_ACTIONS.includes(action.key) ? 'UPDATE' : 'GET', `${action.key}: wrong actionVerb`);
    const handler = functions.get(action.function);
    assert.ok(handler, `${action.key}: function ${action.function} is not defined`);
    const [file, name] = handler.split('.');
    assert.equal(file, 'rovo');
    assert.equal(typeof rovo[name], 'function', `src/rovo.js does not export ${name}`);
  }
});

test('function keys fit Forge limit of 23 characters', () => {
  for (const { key } of modules.function) assert.ok(key.length <= 23, `function key too long: ${key}`);
});

test('app.rovo metadata fits Atlassian limits', () => {
  const { tag, description, keywords } = manifest.app.rovo;
  assert.ok(tag.length >= 1 && tag.length <= 8);
  assert.ok(description.length >= 1 && description.length <= 100);
  assert.ok(keywords.join('').length <= 50);
});

test('the agent has every action; the MCP server and the skill only the read-only ones', () => {
  assert.deepEqual([...modules['rovo:agent'][0].actions].sort(), actionKeys);
  assert.deepEqual([...modules['rovo:mcp'][0].tools].sort(), readOnlyKeys, 'coding agents must never acknowledge');
  assert.deepEqual([...modules['rovo:skill'][0].dependencies.tools].sort(), readOnlyKeys);
  assert.deepEqual(modules['rovo:agent'][0].skills, modules['rovo:skill'].map((s) => s.key));
});

test('the skill file matches its folder and lists every tool', () => {
  const dir = modules['rovo:skill'][0].source.dir;
  const text = read(`${dir}/SKILL.md`);
  const frontmatter = parse(text.split('---')[1]);
  assert.equal(frontmatter.name, dir.split('/').pop());
  assert.match(frontmatter.name, /^[a-z0-9]+(-[a-z0-9]+)*$/);
  assert.ok(frontmatter.name.length <= 55);
  assert.deepEqual(frontmatter['allowed-tools'].split(/\s+/).sort(), readOnlyKeys);
});

test('the agent prompt resource exists', () => {
  const [, ref] = modules['rovo:agent'][0].prompt.split(':');
  const [resourceKey, file] = ref.split(';');
  const resource = manifest.resources.find((r) => r.key === resourceKey);
  assert.ok(resource, `resource ${resourceKey} is not defined`);
  assert.ok(existsSync(new URL(`../${resource.path}/${file}`, import.meta.url)));
});

test('the daily reminders trigger points to an exported handler', async () => {
  const [trigger] = modules.scheduledTrigger;
  assert.equal(trigger.interval, 'day');
  const fn = modules.function.find((f) => f.key === trigger.function);
  assert.equal(fn?.handler, 'reminders.run');
  const reminders = await import('../src/reminders.js');
  assert.equal(typeof reminders.run, 'function');
});

test('the dashboard page, its resolver and its code are wired together', async () => {
  const [page] = modules['jira:globalPage'];
  const { DASHBOARD_MODULE_KEY } = await import('../src/dashboard/dashboard-actions.js');
  assert.equal(page.key, DASHBOARD_MODULE_KEY, 'the resolver refuses calls from any other module key');
  assert.match(read('src/dashboard.js'), /export const handler = resolver\.getDefinitions\(\)/);
  assert.equal(modules.function.find((f) => f.key === page.resolver.function)?.handler, 'dashboard.handler');
  const resource = manifest.resources.find((r) => r.key === page.resource);
  assert.ok(resource && existsSync(new URL(`../${resource.path}`, import.meta.url)));
});
