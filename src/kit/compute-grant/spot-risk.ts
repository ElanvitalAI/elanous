import { opsNumber } from '../ops-values/reader.js';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

export const risks = ['external-pr', 'customer-code', 'untrusted-goal'] as const;
export type Risk = typeof risks[number];
const file = 'guardian-spot-workers/gateway.yaml';
const { gateway } = parse(readFileSync(new URL('../../../graphs/policies/' + file, import.meta.url), 'utf8'));
export function isolatedLimit(at: number, root?: string) {
  const start = Date.parse(gateway.class_start), end = Date.parse(gateway.class_end);
  if (!(start < end)) return 0;
  const limit = (key: string) => opsNumber(file + '#gateway.' + key, root);
  const max = limit('max_cells');
  return at >= start && at < end ? Math.min(max, limit('class_max_cells')) : max;
}
