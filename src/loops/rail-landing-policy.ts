import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { withOpsValues } from '../kit/ops-values/reader.js';
import { parse } from 'yaml';

export const policies = join(import.meta.dir, '../../graphs/policies');
export function landingPolicy(stateRoot?: string) {
  const file = 'rail-on-landing.yaml';
  const p = withOpsValues(file, parse(readFileSync(join(policies, file), 'utf8')), { stateRoot }) as {
    load_wait_graph: string; no_start?: string; no_start_max_min: number; owner: string; ceo_urgent_mark: string; lag_card_min: number; facts_unknown_min: number; held_say_min: number; ops_paths: string[]; excluded: string[];
    step_tail: number; spacing_min: number; leverage_spacing_min: number; release_step_wait_min: number; ask_now: { actors: string[]; valid_min: number }; install_slo_min: number; handoff: string;
    leverage_threshold: number; leverage_paths: Record<string, string[]>;
    risky: { security4: string; security4_extra?: string[]; irreversible: string[]; 'data-migration': string[] };
    council: { members: string[]; security_unanswered_notify: string[]; deadline_min: number; default: 'install' | 'reject'; release_after_min: number; release_seat: string };
  };
  const minutes = (v: number, fallback: number, min = 1, max = 1440) =>
    Number.isFinite(v) ? Math.max(min, Math.min(max, Math.round(v))) : fallback;
  p.lag_card_min = minutes(p.lag_card_min, 60);
  p.facts_unknown_min = minutes(p.facts_unknown_min, p.lag_card_min);
  p.held_say_min = minutes(p.held_say_min, p.facts_unknown_min);
  p.council.deadline_min = minutes(p.council.deadline_min, 15);
  p.council.release_after_min = minutes(p.council.release_after_min, 30);
  p.step_tail = minutes(p.step_tail, 100);
  p.spacing_min = minutes(p.spacing_min, p.lag_card_min);
  p.leverage_spacing_min = Math.min(p.spacing_min, minutes(p.leverage_spacing_min, p.spacing_min));
  p.ask_now = { actors: p.ask_now?.actors ?? [], valid_min: minutes(p.ask_now?.valid_min, p.lag_card_min) };
  p.release_step_wait_min = minutes(p.release_step_wait_min, 10, 0);
  p.install_slo_min = minutes(p.install_slo_min, p.lag_card_min);
  p.leverage_threshold = minutes(p.leverage_threshold, 0, 0, 100);
  return p;
}

/** NO-INSTALL-IN-A-SET-WINDOW: the end of the window that holds every new install now, else null. The window is one value, `no_start`,
 *  written as «start/end» with full times, so it ends by itself. Anything else is no window, and one longer than `no_start_max_min` neither. */
export function noInstallUntil(stateRoot: string | undefined, now: number): number | null {
  const p = landingPolicy(stateRoot);
  const [from, to, more] = String(p.no_start ?? '').split('/').map(t => Date.parse(t));
  return more === undefined && from! <= now && now < to! && to! - from! <= p.no_start_max_min * 60_000 ? to! : null;
}
