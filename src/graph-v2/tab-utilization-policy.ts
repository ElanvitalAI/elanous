export interface TabUtilizationPolicy {
  readonly min_idle_ms: number;
  readonly nudge_cooldown_ms: number;
  readonly max_context_percent: number;
  readonly max_buffer_bytes: number;
}

/** The tab loop consumes these values directly; reject missing, extra and unsafe values before use. */
export function parseTabUtilizationPolicy(value: unknown): TabUtilizationPolicy {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Tab utilization policy must be a map');
  const row = value as Record<string, unknown>;
  const keys = ['min_idle_ms', 'nudge_cooldown_ms', 'max_context_percent', 'max_buffer_bytes'];
  if (Object.keys(row).length !== keys.length || keys.some(key => !Object.hasOwn(row, key)))
    throw new Error('Tab utilization policy must contain exactly the four declared fields');
  if (!keys.every(key => Number.isSafeInteger(row[key]) && (row[key] as number) >= 0)
    || (row.max_context_percent as number) > 100 || (row.max_buffer_bytes as number) === 0)
    throw new Error('Tab utilization policy contains an out-of-range value');
  return row as unknown as TabUtilizationPolicy;
}
