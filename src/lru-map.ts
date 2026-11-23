/**
 * Size-capped Map with LRU eviction (insertion order = last-use order).
 * Mirrors webfleet-mcp's 50k slot-key cap for session/budget maps.
 */

export const DEFAULT_LRU_MAX = 50_000;

/**
 * Touch (re-insert) a key so it becomes most-recently used. Evicts the oldest
 * entries while size exceeds max.
 */
export function lruTouch<V>(map: Map<string, V>, key: string, value: V, max = DEFAULT_LRU_MAX): void {
  map.delete(key);
  map.set(key, value);
  for (const oldest of map.keys()) {
    if (map.size <= max) break;
    map.delete(oldest);
  }
}
