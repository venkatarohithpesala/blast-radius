/**
 * An in-memory stand-in for Forge Key-Value Storage, for tests.
 * Values are deep-copied on the way in and out, like real storage, so tests
 * catch code that accidentally mutates what it read.
 *
 * query() supports what @forge/kvs supports: one `where('key', beginsWith(...))`,
 * limit (max 100), cursor, getMany — results in key order, like the real store.
 */
export function createMemoryKv(initial = {}) {
  const data = new Map(Object.entries(initial).map(([key, value]) => [key, structuredClone(value)]));

  function query() {
    let prefix = '';
    let limit = 10;
    let after = null;
    const builder = {
      where(field, condition) {
        if (field !== 'key' || condition?.condition !== 'BEGINS_WITH') throw new Error('memory-kv: only where("key", beginsWith(...))');
        prefix = String(condition.values[0]);
        return builder;
      },
      limit(value) {
        if (value > 100) throw new Error('memory-kv: limit is at most 100');
        limit = value;
        return builder;
      },
      cursor(value) {
        after = value;
        return builder;
      },
      async getMany() {
        const keys = [...data.keys()].filter((key) => key.startsWith(prefix) && (after === null || key > after)).sort();
        const page = keys.slice(0, limit);
        return {
          results: page.map((key) => ({ key, value: structuredClone(data.get(key)) })),
          ...(keys.length > limit ? { nextCursor: page.at(-1) } : {}),
        };
      },
    };
    return builder;
  }

  // Secret storage is separate, like Forge's: never returned by query().
  const secrets = new Map();

  return {
    data,
    secrets,
    async get(key) {
      return data.has(key) ? structuredClone(data.get(key)) : undefined;
    },
    async set(key, value) {
      data.set(key, structuredClone(value));
    },
    async delete(key) {
      data.delete(key);
    },
    async getSecret(key) {
      return secrets.has(key) ? structuredClone(secrets.get(key)) : undefined;
    },
    async setSecret(key, value) {
      secrets.set(key, structuredClone(value));
    },
    async deleteSecret(key) {
      secrets.delete(key);
    },
    query,
  };
}
