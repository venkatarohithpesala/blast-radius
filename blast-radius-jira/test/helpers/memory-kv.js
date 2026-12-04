/**
 * An in-memory stand-in for Forge Key-Value Storage, for tests.
 * Values are deep-copied on the way in and out, like real storage, so tests
 * catch code that accidentally mutates what it read.
 */
export function createMemoryKv(initial = {}) {
  const data = new Map(Object.entries(initial).map(([key, value]) => [key, structuredClone(value)]));
  return {
    data,
    async get(key) {
      return data.has(key) ? structuredClone(data.get(key)) : undefined;
    },
    async set(key, value) {
      data.set(key, structuredClone(value));
    },
  };
}
