const { LRUCache } = require('lru-cache');

/**
 * Lightweight in-memory cache service used by routes.
 * Wraps lru-cache with a tiny API: get, set, del, reset.
 *
 * Usage examples in codebase:
 *  - cache.get(key)
 *  - cache.set(key, value, ttlMs)
 *  - cache.del(key)
 */

// Reasonable defaults; adjust if needed in the future
const DEFAULT_MAX_ITEMS = 500; // max entries
const DEFAULT_TTL_MS = 5 * 60 * 1000; // 5 minutes

const store = new LRUCache({
  max: DEFAULT_MAX_ITEMS,
  ttl: DEFAULT_TTL_MS,
});

function get(key) {
  return store.get(key);
}

/**
 * Set a value in cache.
 * @param {string} key
 * @param {*} value
 * @param {number} [ttlMs] - optional TTL in milliseconds
 */
function set(key, value, ttlMs) {
  if (typeof ttlMs === 'number' && ttlMs > 0) {
    return store.set(key, value, { ttl: ttlMs });
  }
  return store.set(key, value);
}

/**
 * Delete a key from cache.
 * Provided as `del` to match existing code usage.
 */
function del(key) {
  return store.delete(key);
}

/**
 * Clear the entire cache.
 */
function reset() {
  return store.clear();
}

module.exports = {
  get,
  set,
  del,
  reset,
};
