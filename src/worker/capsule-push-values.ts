// The push limits travel in the existing work-limits launch envelope, including spot queue steps.
import { isServerBody, loadOpsRegistry, opsNumber } from '../kit/ops-values/reader.js';
import { requireBodyReach } from '../kit/ops-values/index.js';

export const PUSH_VALUE_KEYS = ['file_cap', 'extra_files'] as const;
const prefix = 'fleet-conductor.yaml#foreign_pr.';

export function capsulePushValues(stateRoot?: string, readValue: (key: typeof PUSH_VALUE_KEYS[number], stateRoot?: string) => number = (key, root) => opsNumber(prefix + key, root)): Record<string, number> {
  let sent: unknown;
  const text = process.env.ELANOUS_WORK_LIMITS;
  if (text) {
    try { sent = (JSON.parse(text) as Record<string, unknown>).foreign_pr; }
    catch { throw new Error('Invalid carried capsule push values'); }
  }
  const values = sent === undefined ? undefined : sent as Record<string, unknown>;
  return Object.fromEntries(PUSH_VALUE_KEYS.map(key => {
    const registry = loadOpsRegistry().reg;
    const rule = registry?.keys.find(row => row.pattern === prefix + key);
    if (!rule || !registry) throw new Error(`Missing capsule push value rule: ${key}`);
    if (isServerBody()) requireBodyReach(registry, prefix + key);
    const value = values === undefined ? readValue(key, stateRoot) : values?.[key];
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < (rule.min ?? -Infinity) || value > (rule.max ?? Infinity)) {
      throw new Error(`Invalid carried capsule push value: ${key}`);
    }
    return [key, value];
  }));
}
