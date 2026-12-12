export const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
export const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
export const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()).map(x => x.trim()) : []);

/** Wake predicates share numeric bounds with the agent's KPI policies. */
export function resolveWakePolicies(value: unknown, policies: Record<string, unknown>): unknown {
  if (typeof value === 'string') {
    const key = /^\$policies\.([a-z][a-z0-9_]*)$/u.exec(value)?.[1];
    if (!key) return value;
    const bound = Object.hasOwn(policies, key) ? policies[key] : undefined;
    if (typeof bound !== 'number' || !Number.isFinite(bound)) throw new Error(`wake: ${value} must reference a finite numeric policy`);
    return bound;
  }
  if (Array.isArray(value)) return value.map(item => resolveWakePolicies(item, policies));
  if (isObj(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolveWakePolicies(item, policies)]));
  return value;
}
