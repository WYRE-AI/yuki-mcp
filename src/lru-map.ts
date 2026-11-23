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

/**
 * LRU touch that prefers evicting idle entries. If every other entry is busy
 * (isIdle returns false), size may temporarily exceed max rather than
 * resetting an active tenant's state (e.g. a daily budget counter).
 */
export function lruTouchPreferIdle<V>(
  map: Map<string, V>,
  key: string,
  value: V,
  isIdle: (value: V) => boolean,
  max = DEFAULT_LRU_MAX
): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > max) {
    let victim: string | undefined;
    for (const [k, v] of map) {
      if (k === key) continue;
      if (isIdle(v)) {
        victim = k;
        break;
      }
    }
    if (!victim) break;
    map.delete(victim);
  }
}
