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

test('every action is read-only and points to an exported Rovo handler', async () => {
  const rovo = await import('../src/rovo.js');
  const functions = new Map(modules.function.map((f) => [f.key, f.handler]));
  for (const action of modules.action) {
    assert.equal(action.actionVerb, 'GET', `${action.key} must be read-only`);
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

test('the agent, the MCP server and the skill use exactly the same actions', () => {
  assert.deepEqual([...modules['rovo:agent'][0].actions].sort(), actionKeys);
  assert.deepEqual([...modules['rovo:mcp'][0].tools].sort(), actionKeys);
  assert.deepEqual([...modules['rovo:skill'][0].dependencies.tools].sort(), actionKeys);
  assert.deepEqual(modules['rovo:agent'][0].skills, modules['rovo:skill'].map((s) => s.key));
});

test('the skill file matches its folder and lists every tool', () => {
  const dir = modules['rovo:skill'][0].source.dir;
  const text = read(`${dir}/SKILL.md`);
  const frontmatter = parse(text.split('---')[1]);
  assert.equal(frontmatter.name, dir.split('/').pop());
  assert.match(frontmatter.name, /^[a-z0-9]+(-[a-z0-9]+)*$/);
  assert.ok(frontmatter.name.length <= 55);
  assert.deepEqual(frontmatter['allowed-tools'].split(/\s+/).sort(), actionKeys);
});

test('the agent prompt resource exists', () => {
  const [, ref] = modules['rovo:agent'][0].prompt.split(':');
  const [resourceKey, file] = ref.split(';');
  const resource = manifest.resources.find((r) => r.key === resourceKey);
  assert.ok(resource, `resource ${resourceKey} is not defined`);
  assert.ok(existsSync(new URL(`../${resource.path}/${file}`, import.meta.url)));
});
