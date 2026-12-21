// LAND-TRAIN v2 — the train manager's adaptive layer (loop:train-manager@1 · graphs/land/train-situations.yaml). Pure: run-ledger
// events → signals → policy knob changes inside the YAML bounds, each with its reason. No numbers here — they live in the YAML.
import { parse } from 'yaml';
import type { LandTrainPolicy } from './plan.js';
import { parseRefusalTable, type RefusalTable } from './refusals.js';

export type SituationSignal = 'main_red_rate' | 'flaky_rate' | 'unmeasured_rate' | 'host_pass_rate';
export type Knob = 'train.max_cars' | 'classes.scene.max_cars' | 'isolate.max_ejects' | 'train.target_green' | 'check.avoid_host';
export interface KnobAdjust { knob: Knob; scale?: number; add?: number; min?: number; max?: number }
export interface Situation { id: string; signal: SituationSignal; atLeast?: number; below?: number; minSamples: number; reason: string; adjust: KnobAdjust[] }
export interface TrainSituations { supervisor: string; windowChecks: number; /** LAND-TRAIN-BATCH-RESTORE: signals count only events newer than this many minutes · null = no time cap */ windowMin: number | null; /** signal_revision: running = only events stamped with the running code revision */ sameRevision: boolean; situations: Situation[]; /** LAND-REFUSAL-PATTERN: the supervisor's B4/B5 table (refusals.ts) · null = off */ refusals?: RefusalTable | null }

const SIGNALS: readonly SituationSignal[] = ['main_red_rate', 'flaky_rate', 'unmeasured_rate', 'host_pass_rate'];
const KNOBS: readonly Knob[] = ['train.max_cars', 'classes.scene.max_cars', 'isolate.max_ejects', 'train.target_green', 'check.avoid_host'];
const INTEGER_KNOBS: readonly Knob[] = ['train.max_cars', 'classes.scene.max_cars', 'isolate.max_ejects'];

const num = (v: unknown, at: string): number | undefined => {
  if (v === undefined) return undefined;
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`train-situations: ${at} must be a number`);
  return v;
};

export function parseTrainSituations(source: string): TrainSituations {
  const d = parse(source) as Record<string, any> | null;
  if (!d || d.schema !== 1) throw new Error('train-situations: schema 1 required');
  if (typeof d.supervisor !== 'string' || !d.supervisor) throw new Error('train-situations: supervisor required');
  const windowChecks = num(d.window_checks, 'window_checks');
  if (windowChecks === undefined || windowChecks < 1) throw new Error('train-situations: window_checks ≥ 1 required');
  if (!Array.isArray(d.situations)) throw new Error('train-situations: situations must be a list');
  const situations = d.situations.map((s: Record<string, any>, i: number): Situation => {
    const at = `situations[${i}]`;
    if (typeof s?.id !== 'string' || !s.id) throw new Error(`train-situations: ${at}.id required`);
    if (!SIGNALS.includes(s.signal)) throw new Error(`train-situations: ${at}.signal unknown`);
    const atLeast = num(s.at_least, `${at}.at_least`); const below = num(s.below, `${at}.below`);
    if ((atLeast === undefined) === (below === undefined)) throw new Error(`train-situations: ${at} needs exactly one of at_least / below`);
    const minSamples = num(s.min_samples, `${at}.min_samples`) ?? 1;
    if (typeof s.reason !== 'string' || !s.reason) throw new Error(`train-situations: ${at}.reason required (every adjustment is logged with it)`);
    if (!Array.isArray(s.adjust) || !s.adjust.length) throw new Error(`train-situations: ${at}.adjust required`);
    const adjust = s.adjust.map((a: Record<string, unknown>, j: number): KnobAdjust => {
      if (!KNOBS.includes(a?.knob as Knob)) throw new Error(`train-situations: ${at}.adjust[${j}].knob unknown`);
      const knob = a.knob as Knob;
      if ((knob === 'check.avoid_host') !== (s.signal === 'host_pass_rate')) throw new Error(`train-situations: ${at}: check.avoid_host goes with host_pass_rate only`);
      const out: KnobAdjust = { knob };
      for (const k of ['scale', 'add', 'min', 'max'] as const) { const v = num(a[k], `${at}.adjust[${j}].${k}`); if (v !== undefined) out[k] = v; }
      return out;
    });
    return { id: s.id, signal: s.signal, ...(atLeast !== undefined ? { atLeast } : {}), ...(below !== undefined ? { below } : {}), minSamples, reason: s.reason, adjust };
  });
  const windowMin = num(d.window_min, 'window_min') ?? null;
  if (d.signal_revision !== undefined && d.signal_revision !== 'running') throw new Error('train-situations: signal_revision must be running (or absent)');
  return { supervisor: d.supervisor, windowChecks, windowMin, sameRevision: d.signal_revision === 'running', situations, refusals: parseRefusalTable(d.refusals as Record<string, unknown> | undefined) };
}

export interface LedgerSignals { checks: number; mainRed: number; flaky: number; unmeasured: number; hosts: Record<string, { pass: number; fail: number }> }

/** The oldest event time a signal may read (LAND-TRAIN-BATCH-RESTORE · 대표 12-06 11:1x «과거 결함 신호로 묶음을 죽이고 있다») = the
 *  window_min cap · null = no cap. Which CODE measured an event is its `rev` stamp (see ledgerSignals), not a time. */
export function signalSince(s: Pick<TrainSituations, 'windowMin'>, nowMs: number): number | null {
  return s.windowMin !== null ? nowMs - s.windowMin * 60_000 : null;
}

/** Signals of the last `windowChecks` checks in the run ledger (oldest first) · `sinceMs` = drop events older than this and events
 *  whose time cannot be read · `revision` = keep only events stamped `rev: <revision>` — the checks the running code measured (12-06:
 *  checks of the old copied code, a Linux-only slot probe, were 90 % unmeasured; an old process still running after an install writes
 *  its own rev, so its checks never count for the new code). null = no revision filter. */
/** TRAIN-PREEXISTING-RED-EXCLUDE (delta of #48797 · 12-21): the bundle commits a train found red because bare main itself
 *  fails the same check (`train.main-red` · `commit`). Their checks, shards and flaky marks are main's red, never the train's
 *  or the host's — they leave the flaky · unmeasured · host signals and the host red streak. */
export function mainRedCommits(events: readonly Record<string, unknown>[]): Set<string> {
  return new Set(events.flatMap(e => e.event === 'train.main-red' && typeof e.commit === 'string' && e.commit ? [e.commit] : []));
}

export function ledgerSignals(all: readonly Record<string, unknown>[], windowChecks: number, sinceMs: number | null = null, revision: string | null = null): LedgerSignals {
  const events = all.filter((e) => {
    if (revision !== null && e.rev !== revision) return false;
    if (sinceMs === null) return true;
    const t = typeof e.at === 'string' ? Date.parse(e.at) : NaN; return Number.isFinite(t) && t >= sinceMs;
  });
  let start = 0; let seen = 0;
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i]!.event === 'train.check') { seen++; start = i; if (seen >= windowChecks) break; }
  }
  if (seen < windowChecks) start = 0;
  const out: LedgerSignals = { checks: 0, mainRed: 0, flaky: 0, unmeasured: 0, hosts: {} };
  const attributed = mainRedCommits(events);
  for (const e of events.slice(start)) {
    if (e.event !== 'train.main-red' && typeof e.commit === 'string' && attributed.has(e.commit)) continue;
    if (e.event === 'train.check') { out.checks++; if (e.verdict === 'unmeasured') out.unmeasured++; }
    else if (e.event === 'train.main-red') out.mainRed++;
    else if (e.event === 'train.flaky') out.flaky++;
    else if (e.event === 'train.shard' && typeof e.host === 'string' && e.host
        && (e.verdict === 'green' || (e.hostFault !== false && (e.verdict === 'unmeasured' || e.verdict === 'preempted' || e.infra === true)))) {
      const h = (out.hosts[e.host] ??= { pass: 0, fail: 0 });
      if (e.verdict === 'green') h.pass++; else h.fail++;
    }
  }
  return out;
}

export interface Adjustment { situation: string; knob: Knob; from: number | string; to: number | string; reason: string; signal: number }

const getKnob = (p: LandTrainPolicy, k: Exclude<Knob, 'check.avoid_host'>): number =>
  k === 'train.max_cars' ? p.train.maxCars : k === 'classes.scene.max_cars' ? p.classes.scene.maxCars : k === 'isolate.max_ejects' ? p.isolate.maxEjects : p.train.targetGreen;
const setKnob = (p: LandTrainPolicy, k: Exclude<Knob, 'check.avoid_host'>, v: number): void => {
  if (k === 'train.max_cars') p.train.maxCars = v; else if (k === 'classes.scene.max_cars') p.classes.scene.maxCars = v;
  else if (k === 'isolate.max_ejects') p.isolate.maxEjects = v; else p.train.targetGreen = v;
};

/** Apply every situation whose condition holds (in YAML order) to a copy of the policy. */
export function adaptPolicy(policy: LandTrainPolicy, signals: LedgerSignals, situations: TrainSituations): { policy: LandTrainPolicy; adjustments: Adjustment[] } {
  const p: LandTrainPolicy = { ...policy, train: { ...policy.train }, isolate: { ...policy.isolate }, check: { ...policy.check, avoidHosts: [...policy.check.avoidHosts] },
    classes: { scene: { ...policy.classes.scene }, hub: { ...policy.classes.hub } } };
  const adjustments: Adjustment[] = [];
  const holds = (s: Situation, v: number) => (s.atLeast !== undefined ? v >= s.atLeast : v < s.below!);
  for (const s of situations.situations) {
    if (s.signal === 'host_pass_rate') {
      for (const [host, h] of Object.entries(signals.hosts)) {
        const n = h.pass + h.fail; const rate = n ? h.pass / n : 1;
        if (n < s.minSamples || !holds(s, rate) || p.check.avoidHosts.includes(host)) continue;
        p.check.avoidHosts.push(host);
        adjustments.push({ situation: s.id, knob: 'check.avoid_host', from: 'placed', to: `avoid ${host}`, reason: s.reason, signal: Math.round(rate * 100) / 100 });
      }
      continue;
    }
    if (s.signal === 'main_red_rate' || signals.checks < s.minSamples) continue;
    const count = s.signal === 'flaky_rate' ? signals.flaky : signals.unmeasured;
    const rate = count / signals.checks;
    if (!holds(s, rate)) continue;
    for (const a of s.adjust) {
      if (a.knob === 'check.avoid_host') continue;
      const from = getKnob(p, a.knob);
      let to = from * (a.scale ?? 1) + (a.add ?? 0);
      if (a.min !== undefined) to = Math.max(a.min, to);
      if (a.max !== undefined) to = Math.min(a.max, to);
      to = INTEGER_KNOBS.includes(a.knob) ? Math.max(1, Math.round(to)) : Math.round(to * 1000) / 1000;
      if (to === from) continue;
      setKnob(p, a.knob, to);
      adjustments.push({ situation: s.id, knob: a.knob, from, to, reason: s.reason, signal: Math.round(rate * 100) / 100 });
    }
  }
  return { policy: p, adjustments };
}
