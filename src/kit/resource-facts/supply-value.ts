import { opsNumber } from '../ops-values/reader.js';
import { hostCostClass } from './cost-class.js';
import type { HostFact } from './types.js';

export function valuePolicy(root: string) {
  const get = (key: string) => opsNumber('supply-value.yaml#' + key, root);
  const high = get('high');
  return { low: Math.min(high, get('low')), high, weights: [get('local'), get('spot'), get('fixed')] as const,
    migration: get('migration'), margin: get('margin_min') * 60_000, max: get('fixed_max') };
}

// Admission has already checked the lane's fresh capabilities, reserves and memory floor.
export function placementValue(p: ReturnType<typeof valuePolicy>, f: HostFact, load: number, free: number, ramSlots: number, moving: boolean) {
  const cpu = Math.min(free, (p.high - load) * f.ncpu!);
  const room = Math.max(0, Math.min(cpu, ramSlots));
  return p.weights[hostCostClass(f)] * room / (1 + room) - (moving ? p.migration : 0);
}
