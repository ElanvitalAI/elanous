import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { clampOpsNumber, withOpsValues } from '../kit/ops-values/reader.js';
import { loadReadinessContract } from '../kit/host-readiness/contract.js';
import { loadOnboardLedger } from './onboard-door.js';
import type { SpotWorker, SpotFacts } from './spot-workers.js';
import type { LendPolicy } from './spot-warm-pool.js';

const file = 'warm-pool-keeper.yaml';
const minute = 60_000;
interface Rule {
  checks: string[]; role: string; normal: number; peak: number; max: number;
  lead_min?: number; tail_min?: number; idle_min: number; wait_min?: number;
}
interface Policy { lend: LendPolicy; enabled: boolean; interval_min: number; idle_share: number; bundles: Record<string, Rule> }
export function warmPolicy(stateRoot?: string) {
  const doc = parse(readFileSync(new URL('../../graphs/policies/' + file, import.meta.url), 'utf8'));
  const p = withOpsValues(file, doc, { stateRoot }) as Policy;
  p.interval_min = clampOpsNumber(file + '#interval_min', p.interval_min);
  p.idle_share = clampOpsNumber(file + '#idle_share', p.idle_share);
  for (const key of ['warm', 'stale_hours', 'idle_min', 'start_min', 'alert_min', 'step_timeout_s'] as const) p.lend[key] = clampOpsNumber(`${file}#lend.${key}`, p.lend[key]);
  for (const r of Object.values(p.bundles)) {
    if (!r.checks.length || !r.role) throw Error('Invalid warm bundle');
    for (const key of ['normal', 'peak', 'max', 'lead_min', 'tail_min', 'idle_min', 'wait_min'] as const)
      if (r[key] !== undefined) r[key] = clampOpsNumber(file + '#bundles.*.' + key, r[key]);
  }
  return p;
}

// Pending CAP-LEDGER-SPLIT / supply adapter. GUARDIAN submits only servable,
// local-exhausted requests and a shared money allowance. WATCH supplies probe timestamps.
export interface WarmInput {
  at: number; cut?: number; publish?: number; wave?: number; releaseLocalGreen?: boolean;
  spotMinutes: number; idleMinutes: number; approved: number; reviewWait?: number;
  demand: Record<string, { forecast: number; requests: string[] }>;
  hosts: Record<string, { instanceId: string; capability: Record<string, { ok: boolean; at: string }> }>;
}
export interface WarmState {
  at: number; expires: number; target: Record<string, number>; held: Record<string, string>;
  hits: Record<string, string>; restore: string[]; retire: string[]; warm: Record<string, string[]>;
}
export function reconcileWarm(p: Policy, input: WarmInput, workers: SpotWorker[], root: string, now: number,
  idle: (w: SpotWorker) => boolean, grace: (w: SpotWorker) => boolean, previous?: WarmState) {
  const { cut, wave, publish } = input;
  const period = p.interval_min * minute;
  if (!(input.at <= now && now - input.at <= period)) throw Error('Stale GUARDIAN warm facts');
  const age = loadReadinessContract().lifecycle?.get('spot-vm')?.verdictMaxAgeS;
  if (!age) throw Error('Missing spot freshness');
  const proofs = new Map(loadOnboardLedger(root).sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).map(row => [row.host, row]));
  const state: WarmState = { at: now, expires: input.at + period, target: {}, held: {}, hits: {}, restore: [], retire: [], warm: {} };
  // Reserve the next observation window against measured spot minutes. No credit on unread meters.
  const credit = Math.floor((input.spotMinutes * p.idle_share - input.idleMinutes) / p.interval_min);
  let room = Number.isSafeInteger(credit) && input.idleMinutes >= 0 && Number.isSafeInteger(input.approved)
    ? Math.max(0, Math.min(credit, input.approved)) : 0;
  const ready = workers.filter(w => w.market === 'spot' && !w.fixed && w.state === 'ready' && !w.notice
    && !w.quarantineRetiring && w.stage !== 'drill' && idle(w));
  for (const [id, rule] of Object.entries(p.bundles)) {
    const demand = input.demand[id];
    const forecast = Math.max(0, Math.ceil(demand?.forecast ?? 0));
    if (!Number.isFinite(forecast)) throw Error('Invalid forecast for ' + id);
    const window = (start?: number, end?: number) => start != null && end != null && start <= end
      && now >= start - rule.lead_min! * minute && now <= end + rule.tail_min! * minute;
    const peak = id === 'B-FLEET' ? window(wave, wave) : id === 'B-SHARD' ? forecast > 0
      : id === 'B-REVIEW' ? (input.reviewWait ?? 0) > rule.wait_min! : window(cut, publish);
    const want = id === 'B-RELEASE' && input.releaseLocalGreen ? 0
      : Math.max(peak ? rule.peak : rule.normal, id === 'B-SHARD' ? 0 : forecast);
    const stage = 'warm/' + id;
    const recovering: SpotWorker[] = [];
    const pool = ready.filter(w => {
      if (state.held[w.host]) return false;
      const row = input.hosts[w.host], proof = proofs.get(w.host);
      const green = row && !!w.instanceId && row.instanceId === w.instanceId && rule.checks.every(check => {
        const result = row.capability[check], at = Date.parse(result?.at ?? '');
        return result?.ok === true && at >= Date.parse(w.launchedAt) && at <= now && now - at <= age * 1000;
      });
      const passed = proof?.outcome === 'registered' && Date.parse(proof.at) >= Date.parse(w.launchedAt) && Date.parse(proof.at) <= now;
      if (green && passed && w.roles?.includes(rule.role)) return true;
      if (w.stage === stage) {
        state.restore.push(w.host);
        recovering.push(w);
      }
      return false;
    });
    for (const request of demand?.requests ?? []) {
      if (!pool.length || Object.hasOwn(state.hits, request)) continue;
      const index = pool.findIndex(w => previous?.hits?.[request] === w.host);
      const host = pool.splice(Math.max(0, index), 1)[0]!.host;
      state.hits[request] = host;
      state.held[host] = stage;
    }
    const target = Math.min(room, rule.max, want);
    room -= target;
    const keep = pool.slice(0, target);
    for (const w of pool.slice(target)) {
      if (w.stage !== stage) continue;
      if (grace(w) || (room > 0 && (forecast || !(now - Date.parse(w.idleSince ?? '') >= rule.idle_min * minute)))) {
        keep.push(w);
        room = Math.max(0, room - 1);
      } else state.retire.push(w.host);
    }
    state.warm[id] = keep.map(w => w.host);
    for (const w of keep) state.held[w.host] = stage;
    // Preserve capacity under restoration without advertising it as warm or buying it again every tick.
    for (const w of recovering.slice(0, Math.max(0, target - keep.length))) state.held[w.host] = stage;
    state.target[stage] = Math.max(target, keep.length) + Object.values(state.hits).filter(h => state.held[h] === stage).length;
  }
  return state;
}

// Feed the existing locked launch → join → onboard graph. No second cloud actuator or budget path.
export function reserveWarm(facts: SpotFacts, state: WarmState | null, now: number) {
  const d = facts.demand;
  if (!state || !(state.at <= now && now <= state.expires) || !d?.plan || d.hold) return;
  facts.warm = state;
  d.stageLocal = true;
  d.why += ' · HEAL ' + JSON.stringify(state.target);
  for (const [stage, workers] of Object.entries(state.target)) {
    if (!workers) continue;
    d.plan.push({ stage, workers, forecast: workers, servable: workers });
    d.extra += workers;
    if (stage === 'warm/B-PREGATE') d.tscDemand = true;
  }
}
