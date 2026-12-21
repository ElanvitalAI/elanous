import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { ruleFor } from '../ops-values/index.js';
import { loadOpsRegistry, policiesDir, withOpsValues } from '../ops-values/reader.js';

export function triagePolicy() {
  const file = 'hand-triage.yaml';
  const { reg } = loadOpsRegistry();
  const values = withOpsValues(file, parse(readFileSync(join(policiesDir(), file), 'utf8'))) as Record<string, number>;
  for (const key of ['period_min', 'peer_min', 'backoff_min', 'stuck_hands_open_max', 'stuck_hand_reap_minutes', 'heal_success_ratio_min']) {
    const value = values[key]!;
    const rule = reg && ruleFor(reg, file + '#' + key);
    if (!Number.isFinite(value) || rule?.min == null || rule.max == null) throw Error('Invalid hand triage value ' + key);
    values[key] = Math.max(rule.min, Math.min(rule.max, rule.type === 'int' ? Math.floor(value) : value));
  }
  return values;
}
export function triageWindow(now: number, policy = triagePolicy()) {
  return Math.floor(now / (policy.period_min! * 60_000));
}
