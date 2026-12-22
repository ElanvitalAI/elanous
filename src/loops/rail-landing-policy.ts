import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { withOpsValues } from '../kit/ops-values/reader.js';
import { parse } from 'yaml';

export const policies = join(import.meta.dir, '../../graphs/policies');
export function landingPolicy(stateRoot?: string) {
  const file = 'rail-on-landing.yaml';
  const p = withOpsValues(file, parse(readFileSync(join(policies, file), 'utf8')), { stateRoot }) as {
    owner: string; ceo_urgent_mark: string; lag_card_min: number; facts_unknown_min: number; ops_paths: string[]; excluded: string[];
    step_tail: number; spacing_min: number; install_slo_min: number; handoff: string;
    leverage_threshold: number; leverage_paths: Record<string, string[]>;
    risky: { security4: string; security4_extra?: string[]; irreversible: string[]; 'data-migration': string[] };
    council: { members: string[]; deadline_min: number; default: 'install' | 'reject' };
  };
  const minutes = (v: number, fallback: number, min = 1, max = 1440) =>
    Number.isFinite(v) ? Math.max(min, Math.min(max, Math.round(v))) : fallback;
  p.lag_card_min = minutes(p.lag_card_min, 60);
  p.facts_unknown_min = minutes(p.facts_unknown_min, p.lag_card_min);
  p.council.deadline_min = minutes(p.council.deadline_min, 15);
  p.step_tail = minutes(p.step_tail, 100);
  p.spacing_min = minutes(p.spacing_min, p.lag_card_min);
  p.install_slo_min = minutes(p.install_slo_min, p.lag_card_min);
  p.leverage_threshold = minutes(p.leverage_threshold, 0, 0, Object.keys(p.leverage_paths).length);
  return p;
}
