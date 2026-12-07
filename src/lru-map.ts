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
 * Budget-map LRU with a hard size cap.
 *
 * Eviction order (oldest-first via Map insertion order):
 * 1. Prefer "idle" victims (`isPreferredVictim`).
 * 2. If still over cap, hard-evict oldest entries that `canHardEvict`
 *    (typically inFlight === 0), even if they have spent budget today.
 *
 * Collects victims in at most two bounded passes (need = size − max), so a
 * call never scans the map once per excess entry.
 */
export function lruTouchHardCap<V>(
  map: Map<string, V>,
  key: string,
  value: V,
  opts: {
    max?: number;
    isPreferredVictim: (value: V) => boolean;
    canHardEvict: (value: V) => boolean;
  }
): void {
  const max = opts.max ?? DEFAULT_LRU_MAX;
  map.delete(key);
  map.set(key, value);
  if (map.size <= max) return;

  const need = map.size - max;
  const victims: string[] = [];
  const taken = new Set<string>();

  for (const [k, v] of map) {
    if (k === key) continue;
    if (!opts.isPreferredVictim(v)) continue;
    victims.push(k);
    taken.add(k);
    if (victims.length >= need) break;
  }

  if (victims.length < need) {
    for (const [k, v] of map) {
      if (k === key || taken.has(k)) continue;
      if (!opts.canHardEvict(v)) continue;
      victims.push(k);
      if (victims.length >= need) break;
    }
  }

  for (let i = 0; i < need && i < victims.length; i++) {
    map.delete(victims[i]!);
  }
}
