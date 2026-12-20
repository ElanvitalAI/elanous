import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

export const policies = join(import.meta.dir, '../../graphs/policies');
export function landingPolicy() {
  const p = parse(readFileSync(join(policies, 'rail-on-landing.yaml'), 'utf8')) as {
    owner: string; debounce_min: number; lag_card_min: number; ops_paths: string[]; excluded: string[];
    risky: { security4: string; irreversible: string[]; 'data-migration': string[] };
    council: { members: string[]; deadline_min: number; default: 'install' | 'reject' };
  };
  const minutes = (v: number, fallback: number, min = 1, max = 1440) =>
    Number.isFinite(v) ? Math.max(min, Math.min(max, Math.round(v))) : fallback;
  p.debounce_min = minutes(p.debounce_min, 25, 10, 60);
  p.lag_card_min = minutes(p.lag_card_min, 60);
  p.council.deadline_min = minutes(p.council.deadline_min, 15);
  return p;
}
