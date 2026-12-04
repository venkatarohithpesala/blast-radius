// @ts-check
/**
 * What the admin page can do with the registry: load it, preview an import,
 * and save it. src/admin.js exposes these as Forge resolvers.
 *
 * All input from the page is treated as untrusted: YAML is parsed and fully
 * validated (domain/registry.js) before anything is saved.
 */
import { parseRegistryYaml, registryToYaml } from '../domain/registry.js';

/** @typedef {import('../domain/registry.js').Registry} Registry */
/** @typedef {ReturnType<typeof import('../storage/stores.js').createStores>} Stores */

/**
 * A compact view of the registry for the admin page tables.
 * @typedef {Object} RegistrySummary
 * @property {Array<{ id: string, name: string, repository: string, contractFile: string, providerProject: string, consumerCount: number }>} apis
 * @property {Array<{ id: string, team: string, project: string, owner: string, apis: string[], operations: string[] }>} consumers
 */

/**
 * @param {Registry} registry
 * @returns {RegistrySummary}
 */
export function summariseRegistry(registry) {
  const apiNames = new Map(registry.apis.map((api) => [api.id, api.name]));
  return {
    apis: registry.apis.map((api) => ({
      ...api,
      consumerCount: registry.consumers.filter((c) => c.uses.some((use) => use.api === api.id)).length,
    })),
    consumers: registry.consumers.map((consumer) => ({
      id: consumer.id,
      team: consumer.team,
      project: consumer.project,
      owner: consumer.owner,
      apis: consumer.uses.map((use) => apiNames.get(use.api) ?? use.api),
      operations: consumer.uses.flatMap((use) => use.operations),
    })),
  };
}

/**
 * @param {Object} deps
 * @param {Stores} deps.stores
 */
export function createAdminActions({ stores }) {
  return {
    /** The saved registry as a summary plus YAML (the starting point for editing). */
    async load() {
      const registry = await stores.getRegistry();
      return { summary: summariseRegistry(registry), yaml: registryToYaml(registry) };
    },

    /**
     * Check YAML without saving it.
     * @param {unknown} yaml
     */
    async preview(yaml) {
      const { registry, errors } = parseRegistryYaml(typeof yaml === 'string' ? yaml : '');
      return registry ? { ok: true, summary: summariseRegistry(registry), errors: [] } : { ok: false, summary: null, errors };
    },

    /**
     * Validate and save YAML, replacing the current registry.
     * @param {unknown} yaml
     */
    async save(yaml) {
      const { registry, errors } = parseRegistryYaml(typeof yaml === 'string' ? yaml : '');
      if (!registry) return { ok: false, summary: null, errors };
      await stores.saveRegistry(registry);
      return { ok: true, summary: summariseRegistry(registry), errors: [] };
    },
  };
}
