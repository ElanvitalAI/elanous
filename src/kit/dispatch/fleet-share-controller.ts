// FLEET-SHARES-DSP — DSP's bounded, reversible share control.
// The conductor writes the answer; this door only reads it and writes audited ops values.
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { setOpsValue } from '../ops-values/door.js';
import { getPath, rowLive, type OpsValue, type OpsValueRow } from '../ops-values/index.js';
import { resolveOpsValues, withOpsValuesText } from '../ops-values/reader.js';
import { readFleetAnswer, type FleetAnswer } from './fleet-line.js';

export const FLEET_SHARE_KEYS = ['stage_share', 'feature_share', 'ask_share', 'measure_share', 'build_share_min'] as const;
export type FleetShareKey = typeof FLEET_SHARE_KEYS[number];
export type ShareMetric = { readonly landings: number; readonly green: number; readonly waiting: number };

export interface ShareControlPolicy {
  readonly step: number;
  readonly lookbackMin: number;
  readonly starvationRounds: number;
  readonly cooldownHours: number;
  readonly normalNoise: ShareMetric;
  readonly dspKeys: readonly FleetShareKey[];
  readonly floors: Readonly<Record<FleetShareKey, number>>;
  readonly maximums: Readonly<Record<FleetShareKey, number>>;
}
export interface FleetShareDecision { readonly key: FleetShareKey; readonly value: OpsValue; readonly why: string; readonly before: OpsValue; readonly changed: true }
export interface ShareControlResult { readonly changed: boolean; readonly rolledBack: boolean; readonly reason: string; readonly decision?: FleetShareDecision }

interface Pending { key: FleetShareKey; before: OpsValue; appliedAt: string; baseline: ShareMetric }
interface State { pending?: Pending; lastRun?: string; cooldownUntil?: string; starvation?: Record<string, number>; rollback?: { key: FleetShareKey; at: string; why: string } }

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const keyPath: Record<FleetShareKey, readonly string[]> = {
  stage_share: ['mix', 'stage_share'], feature_share: ['mix', 'feature_share'], ask_share: ['board', 'ask_share'],
  measure_share: ['board', 'measure_share'], build_share_min: ['board', 'build_share_min'],
};
const STAGE_SHARE_PARTS = ['impl', 'review', 'repair', 'cheap-check', 'cleanup', 'judge-evidence'] as const;
const ledgerKey = (key: FleetShareKey): string => `fleet-conductor.yaml#${keyPath[key][0]}.${keyPath[key][1]}`;
const emptyState = (): State => ({ starvation: {} });
const readState = (path: string): State => {
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<State>;
    return { ...(raw.pending ? { pending: raw.pending } : {}), ...(typeof raw.lastRun === 'string' ? { lastRun: raw.lastRun } : {}),
      ...(typeof raw.cooldownUntil === 'string' ? { cooldownUntil: raw.cooldownUntil } : {}),
      starvation: isObj(raw.starvation) ? Object.fromEntries(Object.entries(raw.starvation).filter(([, n]) => finite(n)).map(([k, n]) => [k, n as number])) : {},
      ...(raw.rollback ? { rollback: raw.rollback } : {}) };
  } catch { return emptyState(); }
};
const saveState = (path: string, state: State): void => {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`; writeFileSync(tmp, `${JSON.stringify(state)}\n`); renameSync(tmp, path);
};

const metric = (v: unknown): ShareMetric | null => {
  if (!isObj(v) || !finite(v.landings) || !finite(v.green) || !finite(v.waiting)) return null;
  return { landings: v.landings, green: v.green, waiting: v.waiting };
};
const worse = (before: ShareMetric, now: ShareMetric, noise: ShareMetric): boolean =>
  now.landings < before.landings - noise.landings || now.green < before.green - noise.green || now.waiting > before.waiting + noise.waiting;
const answerFresh = (a: FleetAnswer, now: Date, maxMin: number): boolean =>
  a.line_state === 'fresh' && Number.isFinite(Date.parse(a.at)) && now.getTime() - Date.parse(a.at) >= 0 && now.getTime() - Date.parse(a.at) <= maxMin * 60_000;
const allKeys = (v: unknown): v is Record<FleetShareKey, number> => isObj(v) && FLEET_SHARE_KEYS.every(k => finite(v[k]));

function parseControl(raw: unknown): ShareControlPolicy | null {
  if (!isObj(raw) || !finite(raw.step) || raw.step <= 0 || !finite(raw.lookback_min) || raw.lookback_min <= 0 ||
      !finite(raw.starvation_rounds) || raw.starvation_rounds < 1 || !finite(raw.cooldown_hours) || raw.cooldown_hours < 0) return null;
  const noise = isObj(raw.normal_noise) ? raw.normal_noise : {};
  const floors = isObj(raw.floors) ? raw.floors : {}, maximums = isObj(raw.maximums) ? raw.maximums : {};
  if (!finite(noise.landings) || !finite(noise.green) || !finite(noise.waiting) || !allKeys(floors) || !allKeys(maximums)) return null;
  const dspKeys = Array.isArray(raw.dsp_keys) ? raw.dsp_keys.filter((k): k is FleetShareKey => (FLEET_SHARE_KEYS as readonly string[]).includes(String(k))) : [];
  if (!dspKeys.length || dspKeys.some(k => floors[k]! > maximums[k]! || floors[k]! < 0 || maximums[k]! > 1)) return null;
  return { step: raw.step, lookbackMin: raw.lookback_min, starvationRounds: Math.ceil(raw.starvation_rounds), cooldownHours: raw.cooldown_hours,
    normalNoise: { landings: noise.landings, green: noise.green, waiting: noise.waiting }, dspKeys, floors, maximums };
}

/** Missing or malformed policy is a deliberate no-op. Numbers never fall back to code. */
export function controlPolicy(root: string, stateRoot: string): ShareControlPolicy | null {
  try {
    const doc = parse(withOpsValuesText('fleet-conductor.yaml', readFileSync(join(root, 'graphs/policies/fleet-conductor.yaml'), 'utf8'), { stateRoot })) as Obj;
    return parseControl(doc.share_control);
  } catch { return null; }
}

const laneTarget = (lane: string): FleetShareKey => lane === 'proof' || lane === 'review' ? 'stage_share'
  : lane === 'build' ? 'build_share_min' : lane === 'ask' ? 'ask_share' : lane === 'measure' ? 'measure_share' : 'feature_share';
const stageFor = (lane: string): string => lane === 'proof' ? 'judge-evidence' : lane === 'review' ? 'review' : lane === 'repair' ? 'repair' : 'impl';
const laneOrder = (waiting: Readonly<Record<string, number>>, ranks: Readonly<Record<string, number>> = {}): string[] => Object.entries(waiting)
  .filter(([, n]) => finite(n) && n > 0).sort((a, b) => b[1] - a[1] || (ranks[a[0]] ?? Infinity) - (ranks[b[0]] ?? Infinity) || a[0].localeCompare(b[0])).map(([k]) => k);

/** Pure one-step decision. `starvation` is the consecutive lane count retained by DSP between ticks. */
export function decideFleetShare(answer: FleetAnswer, values: Readonly<Record<FleetShareKey, OpsValue>>, policy: ShareControlPolicy, starvation: Readonly<Record<string, number>> = {}): FleetShareDecision | null {
  if (!answer.roster || !isObj(answer.roster) || !answer.seats || !answer.seats.freeByKind) return null;
  if (!Object.values(answer.seats.freeByKind).some(n => finite(n) && n > 0)) return null;
  const protectedLane = ['main-red', 'lost-server'].find(k => (answer.waiting[k] ?? 0) > 0);
  const lane = protectedLane ?? laneOrder(answer.waiting, answer.laneRank).find(k => (starvation[k] ?? 0) >= policy.starvationRounds);
  if (!lane) return null;
  const target = laneTarget(lane);
  if (!policy.dspKeys.includes(target)) return null;
  const old = values[target];
  const why = `fleet answer: lane=${lane} waiting=${answer.waiting[lane] ?? 0} · roster=${Object.keys(answer.roster).length} · seats=${JSON.stringify(answer.seats.freeByKind)}`;
  if (target === 'stage_share') {
    // The policy intentionally leaves the overlay as `{}`.  Start from its implicit
    // all-new-work default so an empty ledger can still move proof/review work.
    const hasMap = isObj(old) && Object.keys(old).length > 0;
    const map = hasMap ? { ...old } as Record<string, number> : { impl: 1 };
    const before = hasMap ? old : { impl: 1 };
    const to = stageFor(lane);
    const sources = STAGE_SHARE_PARTS.filter(k => k !== to).sort((a, b) => (map[b] ?? 0) - (map[a] ?? 0));
    const from = sources.find(k => (map[k] ?? 0) - policy.step >= policy.floors.stage_share);
    if (!from || (map[to] ?? 0) >= policy.maximums.stage_share) return null;
    const amount = Math.min(policy.step, policy.maximums.stage_share - (map[to] ?? 0), (map[from] ?? 0) - policy.floors.stage_share);
    if (!(amount > 0)) return null;
    map[from] = Math.round(((map[from] ?? 0) - amount) * 100) / 100; map[to] = Math.round(((map[to] ?? 0) + amount) * 100) / 100;
    return { key: target, value: map, before, changed: true, why };
  }
  const current = finite(old) ? old : Number.NaN;
  if (!finite(current)) return null;
  const next = Math.min(policy.maximums[target]!, Math.max(policy.floors[target]!, Math.round((current + policy.step) * 100) / 100));
  return next === current ? null : { key: target, value: next, before: current, changed: true, why };
}

function metricsFromKpi(stateRoot: string, now: Date, windowMin: number, fallback: ShareMetric): ShareMetric {
  try {
    // The KPI command and DSP use the same fed-state records for this window.
    const { fedKpi } = require('../../fed-state/kpi.js') as typeof import('../../fed-state/kpi.js');
    const { fedStatePath } = require('../../fed-state/ledger.js') as typeof import('../../fed-state/ledger.js');
    const k = fedKpi({ window: `${windowMin}m`, now, path: fedStatePath(stateRoot) });
    if (finite(k.landed) && finite(k.aux?.greens) && finite(k.hours) && k.hours > 0)
      return { landings: k.landed / k.hours, green: k.aux.greens / k.hours, waiting: fallback.waiting };
  } catch { /* unknown is never worse */ }
  return fallback;
}

function acquire(path: string): boolean {
  try { mkdirSync(path); writeFileSync(join(path, 'owner'), `${process.pid}\n`); return true; }
  catch {
    try { if (Date.now() - statSync(path).mtimeMs > 60_000) { rmSync(path, { recursive: true, force: true }); mkdirSync(path); writeFileSync(join(path, 'owner'), `${process.pid}\n`); return true; } } catch { /* another tick owns it */ }
    return false;
  }
}

function liveRow(rows: readonly OpsValueRow[], key: string, now: Date): OpsValueRow | undefined {
  const row = rows.find(r => r.key === key); return row && rowLive(row, now.getTime()) ? row : undefined;
}

/** One DSP action at most. It is fail-closed for stale answers, unreadable ledgers, person overrides, and overlapping ticks. */
export async function controlFleetShares(root: string, stateRoot: string, now: Date, signal?: AbortSignal): Promise<ShareControlResult> {
  const lock = join(stateRoot, 'loop-agents', 'dsp', 'fleet-share-control.lock');
  if (!acquire(lock)) return { changed: false, rolledBack: false, reason: 'share control is already running; one DSP step per tick' };
  try {
    const policy = controlPolicy(root, stateRoot);
    if (!policy) return { changed: false, rolledBack: false, reason: 'share_control policy is missing or unreadable; no share changed' };
    const conductor = join(stateRoot, 'loop-agents', 'fleet-conductor'), answer = readFleetAnswer(conductor);
    if (!answer || !answer.metrics || !answerFresh(answer, now, policy.lookbackMin)) return { changed: false, rolledBack: false, reason: 'line-answer is old, broken or missing metrics' };
    let resolved;
    try { resolved = resolveOpsValues(stateRoot); } catch { return { changed: false, rolledBack: false, reason: 'ops-values ledger is unreadable; no share changed' }; }
    if (resolved.unreadable) return { changed: false, rolledBack: false, reason: 'ops-values ledger is unreadable; no share changed' };
    const fallbackMetrics = metric(answer.metrics);
    if (!fallbackMetrics) return { changed: false, rolledBack: false, reason: 'line-answer metrics are missing or invalid; no share changed' };
    // The conductor answer is the observed 20-minute window for this tick. Keep
    // the decision tied to that receipt so a later answer can prove a regression
    // without silently substituting a different process-wide KPI window.
    const path = join(stateRoot, 'loop-agents', 'dsp', 'fleet-share-control.json'), state = readState(path), metrics = fallbackMetrics;
    const pendingAge = state.pending ? now.getTime() - Date.parse(state.pending.appliedAt) : Number.POSITIVE_INFINITY;
    if (state.pending && pendingAge < policy.lookbackMin * 60_000) {
      return { changed: false, rolledBack: false, reason: `share change is pending judgment until ${new Date(Date.parse(state.pending.appliedAt) + policy.lookbackMin * 60_000).toISOString()}` };
    }
    if (state.pending && pendingAge >= policy.lookbackMin * 60_000) {
      if (worse(state.pending.baseline, metrics, policy.normalNoise)) {
        const key = ledgerKey(state.pending.key), row = liveRow(resolved.rows, key, now);
        if (row && row.by.toUpperCase() !== 'DSP') {
          delete state.pending; saveState(path, state);
          return { changed: false, rolledBack: false, reason: `${key} is owned by ${row.by}; rollback left untouched` };
        }
        if (signal?.aborted) return { changed: false, rolledBack: false, reason: 'share control timed out before rollback' };
        const out = await setOpsValue({ key, value: state.pending.before, by: 'DSP', why: `DSP rollback after ${policy.lookbackMin} minutes: KPI rates worsened beyond normal noise (${state.pending.baseline.landings}/${state.pending.baseline.green}/${state.pending.baseline.waiting} → ${metrics.landings}/${metrics.green}/${metrics.waiting})` }, { root, stateRoot, now });
        const rolledKey = state.pending.key; delete state.pending; state.cooldownUntil = new Date(now.getTime() + policy.cooldownHours * 3_600_000).toISOString();
        state.rollback = { key: rolledKey, at: now.toISOString(), why: out.ok ? 'metrics worsened; share restored' : `ledger refused rollback: ${out.error ?? 'unknown'}` }; saveState(path, state);
        return { changed: out.ok, rolledBack: out.ok, reason: state.rollback.why };
      }
      delete state.pending; saveState(path, state);
    }
    if (state.cooldownUntil && Date.parse(state.cooldownUntil) > now.getTime()) return { changed: false, rolledBack: false, reason: `share rollback cooldown until ${state.cooldownUntil}` };
    if (state.lastRun === answer.run) return { changed: false, rolledBack: false, reason: 'one DSP step per tick' };
    state.starvation ??= {};
    const seenLanes = new Set(Object.keys(answer.waiting));
    for (const lane of new Set([...Object.keys(state.starvation), ...seenLanes])) {
      const count = answer.waiting[lane] ?? 0;
      state.starvation[lane] = count > 0 ? (state.starvation[lane] ?? 0) + 1 : 0;
    }
    const doc = parse(withOpsValuesText('fleet-conductor.yaml', readFileSync(join(root, 'graphs/policies/fleet-conductor.yaml'), 'utf8'), { stateRoot })) as Obj;
    const values = {} as Record<FleetShareKey, OpsValue>;
    for (const key of FLEET_SHARE_KEYS) values[key] = getPath(doc, keyPath[key]) as OpsValue;
    const decision = decideFleetShare(answer, values, policy, state.starvation);
    state.lastRun = answer.run;
    if (!decision) { saveState(path, state); return { changed: false, rolledBack: false, reason: 'no lane starved for the policy rounds or share is at its bound' }; }
    const key = ledgerKey(decision.key), row = liveRow(resolved.rows, key, now);
    if (row && row.by.toUpperCase() !== 'DSP') { saveState(path, state); return { changed: false, rolledBack: false, reason: `${key} is owned by ${row.by}; DSP left it untouched` }; }
    if (signal?.aborted) { saveState(path, state); return { changed: false, rolledBack: false, reason: 'share control timed out before write' }; }
    const out = await setOpsValue({ key, value: decision.value, by: 'DSP', why: decision.why }, { root, stateRoot, now });
    if (out.ok) state.pending = { key: decision.key, before: decision.before, appliedAt: now.toISOString(), baseline: metrics };
    saveState(path, state);
    return { changed: out.ok, rolledBack: false, decision, reason: out.ok ? 'DSP changed one share' : `ops-values refused: ${out.error ?? 'unknown'}` };
  } catch (error) {
    return { changed: false, rolledBack: false, reason: `share control failed safely: ${String(error).slice(0, 160)}` };
  } finally { try { rmSync(lock, { recursive: true, force: true }); } catch { /* no blocker */ } }
}
