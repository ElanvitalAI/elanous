import { capabilityView } from '../host-readiness/capability.js';
import { eligibleOverride, KNOB, knobOf } from '../resource-facts/cap-knobs.js';
// STAGE-SLOTS-BY-PRESSURE — the live deps of the stage slot allocator (kit/stage-slots/index.ts).
// Reads: the policy (graphs/policies/stage-slots.yaml) · the consumers' signal rows ({stateRoot}/loop-agents/guardian/
// stage-signals.jsonl) · the world registry (kit/resource-facts) · the RES host-slot ledger (slot-capacity-policy · active
// leases) · the gh-governor ledger (the land graph lane's hourly GraphQL use) · the previous snapshot.
// Writes: the snapshot ({stateRoot}/loop-agents/guardian/stage-slots.json = the graph's goal) · one incident per dropped lane host.
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { acquireLockSync } from '../../storage/file-lock.js';
import { parse } from 'yaml';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { eligibility, servesPurpose, isRoutePurpose, resourceFacts } from '../resource-facts/index.js';
import { onboardStateRoot } from '../resource-facts/route.js';
import { liveReadinessGate } from '../host-readiness/index.js';
import { readSpotOnboardFailures } from '../res-organs/world-rows-live.js';
import { handPurpose, reservedTestSlots, testReserveShare } from './test-reserve.js';
import { queueSignals } from './queues.js';
import { batchTakesFleetSlot } from './occupancy.js';
import { QUEUE_STAGES } from './policy.js';
import { clampOpsNumber, withOpsValues } from '../ops-values/reader.js';
import { barredGateHostSet, landingGateHostSet, movedGateHostSet } from '../resource-facts/check-pool.js';
import { applyStageSlotsOverrides, validateStageSlotsOverride, type StageSlotsOverride } from './knob.js';
import { fastWindowOf, parseFastPolicy, readFastState, type FastPolicy, type FastWindow } from './fast.js';
import { authorSlotsFrom, carriedSignalOf, queueAgeMinutes, implSlotsFrom, landSlotsFrom, parseStageSlotsPolicy, releaseSlotsFrom, reviewSignalOf, reviewSlotsFrom, stageSignals, stageSlotsOrBound, stageSlotsTick, type ActiveTick, type LaneHost, type ReviewInput, type Stage, type StageDemand, type StageSilence, type StageSlotsPolicy, type StageSlotsSnapshot, type ThroughputGap } from './index.js';

const repoRoot = (): string => resolve(import.meta.dir, '../../..');
export const stageSlotsPolicyPath = (root = repoRoot()): string => join(root, 'graphs', 'policies', 'stage-slots.yaml');
const guardianDir = (stateRoot = elanousStateRoot()): string => join(stateRoot, 'loop-agents', 'guardian');
export const stageSlotsSnapshotPath = (stateRoot?: string): string => join(guardianDir(stateRoot), 'stage-slots.json');
export const stageRunsPath = (stateRoot?: string): string => join(guardianDir(stateRoot), 'stage-runs.jsonl');
export const stageSignalsPath = (stateRoot?: string): string => join(guardianDir(stateRoot), 'stage-signals.jsonl');

/** CAPACITY-OPS-VALUES: the YAML with the ledger overlay (`eln ops-value set stage-slots.yaml#stages.land.wait_per_slot_up …`). */
export function liveStageSlotsPolicy(path = stageSlotsPolicyPath(), opts: { stateRoot?: string; now?: Date | number } = {}): StageSlotsPolicy {
  const doc = withOpsValues('stage-slots.yaml', parse(readFileSync(path, 'utf8')), opts) as {
    stages: Record<string, { ceiling: number; remote_lane?: Record<string, number> }>; queue_defaults?: Record<string, number>;
  };
  const testLane = doc.stages.test?.remote_lane;
  for (const key of ['ram_gb_per_slot', 'cores_per_slot']) {
    if (testLane?.[key] !== undefined)
      testLane[key] = clampOpsNumber(`stage-slots.yaml#stages.test.remote_lane.${key}`, testLane[key]!);
  }
  if (doc.queue_defaults) {
    for (const key of ['start', 'wait_per_slot_up'])
      doc.queue_defaults[key] = clampOpsNumber('stage-slots.yaml#queue_defaults.' + key, doc.queue_defaults[key]!);
    for (const stage of QUEUE_STAGES) {
      const row = doc.stages[stage];
      if (row) row.ceiling = clampOpsNumber(`stage-slots.yaml#stages.${stage}.ceiling`, row.ceiling);
    }
  }
  return parseStageSlotsPolicy(doc);
}

/** LAND-SLOTS-NO-FIXED-BOUNDS: the land lane's per-host room is measured under the guardian's scale_headroom
 *  (graphs/loop-agents/guardian/agent.yaml) · unreadable → null (each measured-less host then gives one slot). */
export function withGuardianHeadroom(policy: StageSlotsPolicy, headroom: () => number = () => (require('../../guardian-agent/def.js') as typeof import('../../guardian-agent/def.js')).gp('scale_headroom'),
  // LAND-SLOTS-CAPACITY-ROOM: the guardian's overload line (host_load_per_cpu_max) bounds the capacity room basis · unreadable → null (free rule).
  overloadLine: () => number = () => (require('../../guardian-agent/def.js') as typeof import('../../guardian-agent/def.js')).gp('host_load_per_cpu_max')): StageSlotsPolicy {
  const stages = { ...policy.stages };
  for (const stage of ['land', 'impl', 'test'] as const) {
    const current = stages[stage];
    if (!current?.remoteLane || current.remoteLane.slotsPerHost !== null) continue;
    let h: number | null = null;
    try { h = headroom(); } catch { h = null; }
    let o: number | null = null;
    if (current.remoteLane.roomBasis === 'capacity') { try { o = overloadLine(); } catch { o = null; } }
    stages[stage] = { ...current, remoteLane: { ...current.remoteLane, headroom: h, overloadLine: o } };
  }
  return { ...policy, stages };
}

const readJson = (path: string): unknown => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };

// STAGE-SLOTS-TICK-TIMEOUT-BUSY (12-15: the tick ran past its 240 s node budget on a loaded HQ — the 6.8 MB stage-signals ledger was
// parsed 3–4× per tick (the allocator's rows · every recordStageSignal's trim · the measure) and the registry ⊕ resource ledger once per
// lane): inside `withTickReads` each ledger is read once and its read count is reported with the tick. Outside it nothing is cached.
interface TickReads { readonly signals: Map<string, unknown[]>; readonly once: Map<string, unknown>; readonly reads: Record<string, number> }
let tickReads: TickReads | null = null;
export function withTickReads<T>(fn: () => T): { value: T; reads: Record<string, number> } {
  const outer = tickReads;
  const mine: TickReads = outer ?? { signals: new Map(), once: new Map(), reads: {} };
  tickReads = mine;
  try { return { value: fn(), reads: { ...mine.reads } }; } finally { tickReads = outer; }
}
/** The value of one ledger read, computed once per tick (a plain call outside `withTickReads`). */
function readOnce<T>(key: string, fn: () => T): T {
  const t = tickReads;
  if (!t) return fn();
  if (t.once.has(key)) return t.once.get(key) as T;
  const v = fn();
  t.once.set(key, v); t.reads[key] = (t.reads[key] ?? 0) + 1;
  return v;
}

export const parseSignalFile = (path: string): unknown[] => {
  if (!existsSync(path)) return [];
  const out: unknown[] = [];
  for (const line of readFileSync(path, 'utf8').split('\n')) { if (!line.trim()) continue; try { out.push(JSON.parse(line)); } catch { /* torn line */ } }
  return out;
};

/** The signal rows (one JSON object per line · unreadable lines skipped). */
export function readStageSignals(path = stageSignalsPath()): unknown[] {
  const t = tickReads;
  if (!t) return parseSignalFile(path);
  let rows = t.signals.get(path);
  if (!rows) { rows = parseSignalFile(path); t.signals.set(path, rows); t.reads['stage-signals'] = (t.reads['stage-signals'] ?? 0) + 1; }
  return rows.slice();
}

/** A consumer's signal row; false means it was not recorded. Retain the newest rows within both policy limits. */
export function recordStageSignal(row: Record<string, unknown>, opts: { path?: string; keepRows?: number } = {}): boolean {
  const path = opts.path ?? stageSignalsPath();
  try {
    mkdirSync(dirname(path), { recursive: true });
    const policy = liveStageSlotsPolicy();
    const keep = opts.keepRows ?? policy.signalsKeepRows;
    const line = JSON.stringify(row);
    if (Buffer.byteLength(line) + 1 > Math.min(policy.signalsMaxRowBytes, policy.signalsMaxBytes)) return false;
    const release = acquireLockSync(`${path}.lock`, { breakDeadHolder: true, staleMs: Infinity });
    try {
      let text: string;
      try { text = readFileSync(path, 'utf8'); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; text = ''; }
      const lines = text.split('\n').filter(l => l.trim());
      lines.push(line);
      const kept: string[] = [];
      let bytes = 0;
      for (let i = lines.length - 1; i >= 0 && kept.length < keep; i--) {
        const size = Buffer.byteLength(lines[i]!) + 1;
        if (bytes + size > policy.signalsMaxBytes) break;
        kept.push(lines[i]!); bytes += size;
      }
      kept.reverse();
      writeFileSync(`${path}.tmp`, `${kept.join('\n')}\n`);
      renameSync(`${path}.tmp`, path);
      if (tickReads) {
        const parsed: unknown[] = [];
        for (const entry of kept) { try { parsed.push(JSON.parse(entry)); } catch { /* torn line */ } }
        tickReads.signals.set(path, parsed);
      }
      return true;
    } finally { release(); }
  } catch { return false; }
}

/** TEST-RUN-DESK-TICK-TIMEOUT: active host-slot leases per host, folded once per frozen ledger snapshot (the desk asks for every
 *  lane each pass · the shared reader hands back the same frozen array until the ledger grows). Read-only for callers. */
const activeSlotMemo = new WeakMap<readonly unknown[], { at: number; until: number; active: ReadonlyMap<string, number>; hands: ReadonlyMap<string, number> }>();
export function activeHostSlots<E>(events: readonly E[], records: (events: readonly E[]) => ReadonlyArray<{ kind: string; state: string; host: string; expiresAt?: string; purpose?: string }>, now = Date.now(), handsOnly = false): ReadonlyMap<string, number> {
  // GATE-DESK-TICK-SUBTHREAD-TIMEOUT: memo first (only immutable arrays are stored) · Object.isFrozen walks a whole JSC array, so the
  // immutability check runs on a miss only and asks the shared reader's snapshot set first (O(1))
  const hit = activeSlotMemo.get(events);
  if (hit && now >= hit.at && now < hit.until) return handsOnly ? hit.hands : hit.active;
  const frozen = (require('../../resource-ledger/resource-ledger.js') as typeof import('../../resource-ledger/resource-ledger.js')).isLedgerSnapshot(events); // r2: only an immutable snapshot is memoized — a mutable array refolds
  const active = new Map<string, number>();
  const hands = new Map<string, number>();
  let until = Infinity;
  for (const l of records(events)) if (l.kind === 'host' && l.state === 'active') {
    const expiry = Date.parse(l.expiresAt ?? '');
    if (expiry <= now) continue;
    if (Number.isFinite(expiry)) until = Math.min(until, expiry);
    active.set(l.host, (active.get(l.host) ?? 0) + 1);
    if (handPurpose(l.purpose ?? '')) hands.set(l.host, (hands.get(l.host) ?? 0) + 1);
  }
  if (frozen) activeSlotMemo.set(events, { at: now, until, active, hands });
  return handsOnly ? hands : active;
}

/** The lane hosts: every registry host with the route purpose's role, its eligibility, its RES host-slot numbers and the
 *  guardian's measured load (a load older than `loadMaxAgeMin` is unmeasured — the lane then gives that host one slot).
 *  `keptCount`: LIGHT-LIMIT-SEES-KEPT-SERVERS (12-29 12:04Z): the light checks' limit was read off the servers the landing checks had left them at that
 *  minute: one server, so 6 for the next ten minutes. The desk lent them more a minute later: 15 places free, 366 checks waiting, the limit full.
 *  The limit counts a kept server like any other. Who gets it is decided at each placement. */
export function liveLaneHosts(purpose: string, now = Date.now(), loadMaxAgeMin = 15, ledgerPath?: string, keptCount = false): LaneHost[] {
  if (!isRoutePurpose(purpose)) throw new Error(`stage-slots policy: remote_lane.route_purpose ${purpose} is not a route purpose`);
  const closedWorld = process.env.RESOURCE_FACTS_CLOSED_WORLD === '1';
  const facts = readOnce(`resource-facts:${ledgerPath ?? ''}:${closedWorld}`, () => resourceFacts({ ...(ledgerPath ? { ledgerPath } : {}), closedWorld }));
  const moved = (purpose === 'pregate' || purpose === 'cheap-check') ? (purpose === 'pregate' ? barredGateHostSet : landingGateHostSet)(facts.hosts, { nowMs: now }) : new Set<string>();
  const { capOf, activeOf, handsOf, seatsReadable } = liveHostSlots(now, ledgerPath);
  const share = readOnce('test-reserve-share', testReserveShare);
  return facts.hosts.filter((f) => eligibleOverride(f, purpose) === true || servesPurpose(f.roles, purpose) || (purpose === 'tsc' && f.roles.includes('test-shard')) || (purpose === 'cheap-check' && moved.has(f.host.toLowerCase()))).map((f) => {
    const isMoved = moved.has(f.host.toLowerCase());
    const e = purpose === 'pregate' && isMoved && !keptCount
      ? { host: f.host, ok: false, why: 'moved to cheap-check pool', fact: f }
      : eligibility(purpose === 'cheap-check' && isMoved && !f.roles.includes('hand') ? { ...f, roles: [...f.roles, 'hand'] } : f, purpose);
    const at = f.loadAt ? Date.parse(f.loadAt) : NaN;
    const totalRam = (f.guardian?.capacity as { memGb?: number } | undefined)?.memGb;
    const fresh = typeof f.load1 === 'number' && Number.isFinite(at) && now - at <= loadMaxAgeMin * 60_000;
    const cap = capOf(f.host);
    const testReserve = reservedTestSlots(f.roles, cap ?? f.ncpu ?? 0, share);
    return { host: f.host, ok: e.ok, why: e.why, capacity: cap === null ? null : Math.max(0, cap - (handPurpose(purpose) ? testReserve : 0)), active: activeOf(f.host), seatsReadable, handActive: handsOf(f.host), testReserve, ...(f.ncpu ? { ncpu: f.ncpu } : {}), ...(purpose === 'pregate' ? { overloadLine: knobOf(f, KNOB.loadLine) } : {}), ramGb: totalRam ?? f.spotProfile?.ramGiB ?? null, ...(fresh ? { load1: f.load1! } : {}) };
  });
}

export function liveHostSlots(now: number, ledgerPath?: string) {
  let capOf = (_h: string): number | null => null;
  let activeOf = (_h: string): number => 0;
  let handsOf = (_h: string): number => 0;
  let seatsReadable = false;
  try {
    const r = require('../../resource-ledger/resource-ledger.js') as typeof import('../../resource-ledger/resource-ledger.js');
    // GATE-DESK-ROOM-PHASE-SLOW: only the slot rows (lease.* ⊕ slot-capacity-policy) — from the room view's byte offset, not the whole ledger
    const rv = require('../../resource-ledger/room-view.js') as typeof import('../../resource-ledger/room-view.js');
    const events = readOnce(`resource-ledger-slots:${ledgerPath ?? ''}`, () => rv.readRoomLedgerView(ledgerPath || process.env.RESOURCE_FACTS_LEDGER || r.resourceLedgerPath()).slotEvents);
    const active = activeHostSlots(events, r.slotLeaseRecords, now);
    capOf = (h) => r.latestSlotCapacityPolicy(events, 'host', h)?.capacity ?? null;
    activeOf = (h) => active.get(h) ?? 0;
    const hands = activeHostSlots(events, r.slotLeaseRecords, now, true);
    handsOf = h => hands.get(h) ?? 0;
    seatsReadable = rv.lastRoomViewRead()?.why !== 'no ledger';
  } catch { /* the desk must not name an unread ledger as full or free */ }
  return { capOf, activeOf, handsOf, seatsReadable };
}

/** Share (0–1) of the land graph lane's hourly GraphQL budget left · null = no lane / no governor (never blocks). */
export function liveLandGhShareLeft(): number | null {
  try {
    const g = require('../gh-governor/index.js') as typeof import('../gh-governor/index.js');
    const d = g.liveGhGovernorDeps();
    if (!d) return null;
    const actor = 'graph:land-graph'; // the land graph's lane handle (graph runner actor graph:<id>/<runId> · gh-governor.yaml lanes)
    const lane = g.laneOf(d.policy, actor);
    if (!lane || lane.graphqlPerHour <= 0) return null;
    // GUARDIAN-SLOT-STALE-GH-BUDGET: the share of the lane's wall IN FORCE (literal ⊕ measured global headroom · re-read every tick),
    // the same wall the governor refuses at — never the literal alone (12-18: 12% «left» while the account had 86%).
    const use = g.graphqlUseLastHour(d, { seat: d.seat, actor, lane });
    const wall = g.laneCapNow(d.policy, lane, use);
    return Math.max(0, 1 - use.lane / wall.cap);
  } catch { return null; }
}

// ── throughput targets (graphs/policies/throughput-targets.yaml · the one place) ─────────────────────────────────────────

export interface ThroughputTargets { readonly landsPerHour: number; readonly greensPerHour: number }
export const throughputTargetsPath = (root = repoRoot()): string => join(root, 'graphs', 'policies', 'throughput-targets.yaml');
/** Parse the targets file · a missing / non-positive number throws (no invented target). */
export function parseThroughputTargets(doc: unknown): ThroughputTargets {
  const t = ((doc && typeof doc === 'object' ? (doc as Record<string, unknown>).targets : null) ?? {}) as Record<string, unknown>;
  const n = (k: string): number => { const v = t[k]; if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) throw new Error(`throughput-targets policy: invalid targets.${k}`); return v; };
  return { landsPerHour: n('lands_per_hour'), greensPerHour: n('greens_per_hour') };
}
export function liveThroughputTargets(path = throughputTargetsPath()): ThroughputTargets {
  const standing = parseThroughputTargets(parse(readFileSync(path, 'utf8')));
  // OP-PHASE-LEDGER: the shipped file's numbers are the standing targets — an open OP phase (`eln phase set ACCEL --land 20 …`) wins
  if (path !== throughputTargetsPath() || process.env.ELANOUS_PHASE_OFF === '1') return standing;
  try { return (require('../op-phase/live.js') as typeof import('../op-phase/live.js')).liveTargetsInForce(standing); } catch { return standing; }
}
/** THROUGHPUT-FAST-MODE: the `fast` block of the same file. */
export function liveFastPolicy(path = throughputTargetsPath()): FastPolicy {
  return parseFastPolicy(parse(readFileSync(path, 'utf8')));
}
/** The open FAST window at `now` · null = none / unreadable policy (never blocks the normal rules). */
export function liveFastWindow(stateRoot: string, now: number, headroom: (key: string) => number = (k) => (require('../../guardian-agent/def.js') as typeof import('../../guardian-agent/def.js')).gp(k)): FastWindow | null {
  try {
    const policy = liveFastPolicy();
    // OP-PHASE-LEDGER: FAST is absorbed into the phase — a phase with `fast: true` (ACCEL · SURGE) opens the window for its whole
    // life; the old window file (opened before this change) is still honoured until it ends.
    const legacy = readFastState(stateRoot);
    const fromPhase = process.env.ELANOUS_PHASE_OFF === '1' ? null : (() => { try { return (require('../op-phase/live.js') as typeof import('../op-phase/live.js')).liveFastFromPhase(stateRoot, now); } catch { return null; } })();
    return fastWindowOf(fromPhase ?? legacy, policy, headroom(policy.laneHeadroomPolicy), now) ?? fastWindowOf(legacy, policy, headroom(policy.laneHeadroomPolicy), now);
  } catch { return null; }
}

/** Measured lands/h · greens/h: the pulse's newest verdict row (`eln pulse throughput` · {stateRoot}/loops/throughput-controller.jsonl)
 *  when it is at most `maxAgeMin` old · else main's first-parent commits of the last hour · else the land graph's own lands in the signal rows of the last hour · greens unmeasured. */
export function measuredThroughput(stateRoot: string, signalRows: readonly unknown[], now: number, maxAgeMin = 90): { lands: number | null; greens: number | null; from: string } {
  const p = join(stateRoot, 'loops', 'throughput-controller.jsonl');
  try {
    const lines = existsSync(p) ? readFileSync(p, 'utf8').trim().split('\n').slice(-50).reverse() : [];
    for (const l of lines) {
      const r = (() => { try { return JSON.parse(l) as { at?: string; lands?: unknown; greens?: unknown }; } catch { return null; } })();
      const at = r?.at ? Date.parse(r.at) : NaN;
      if (!r || !Number.isFinite(at) || typeof r.lands !== 'number') continue;
      if (now - at > maxAgeMin * 60_000) break;
      return { lands: r.lands, greens: typeof r.greens === 'number' ? r.greens : null, from: `pulse ${r.at!.slice(11, 16)}Z` };
    }
  } catch { /* unreadable pulse ledger → main itself */ }
  try {
    const m = require('../../fed-state/main-landings.js') as typeof import('../../fed-state/main-landings.js');
    const landed = m.mainCommits(new Date(now - 60 * 60_000), new Date(now));
    if (landed) return { lands: landed.length, greens: null, from: 'git main first-parent (1h)' };
  } catch { /* git does not answer → the signal rows */ }
  const rows = (signalRows as Array<Record<string, unknown> | null>).filter((r): r is Record<string, unknown> => !!r && r.stage === 'land' && !r.carried && typeof r.at === 'string' && Date.parse(r.at) > now - 60 * 60_000);
  return rows.length ? { lands: rows.reduce((n, r) => n + (typeof r.done === 'number' ? r.done : 0), 0), greens: null, from: 'land signal rows (1h)' } : { lands: null, greens: null, from: 'unmeasured' };
}

// ── busy consumer · review measure (the allocator's own signal rows) ───────────────────────────────────────────────────

/** The land tick lock's live holder info (pid alive + lock file mtime as tick start) · null = no live tick. */
export function landTickInfo(stateRoot = elanousStateRoot()): ActiveTick | null {
  try {
    const p = join(stateRoot, 'land-graph', 'tick.lock');
    const pid = Number(readFileSync(p, 'utf8').trim());
    if (!Number.isInteger(pid) || pid <= 0) return null;
    let alive = false;
    try { process.kill(pid, 0); alive = true; } catch (e) { alive = (e as NodeJS.ErrnoException).code === 'EPERM'; }
    if (!alive) return null;
    const startedAt = (() => { try { return statSync(p).mtimeMs; } catch { return null; } })();
    return { startedAt };
  } catch { return null; }
}

/** The land tick lock is held by a live process (a long tick is busy, not silent). */
export function landTickBusy(stateRoot = elanousStateRoot()): boolean {
  return landTickInfo(stateRoot) !== null;
}

/** ALLOC-SIGNAL-GAP-CARRY: carry-row heartbeat interval (ms) for a long land tick — derived from YAML signal_period_min
 *  (sustainMin) · null when the land stage is unwired or the policy cannot be read. */
export function landCarryIntervalMs(path = stageSlotsPolicyPath()): number | null {
  try {
    const land = liveStageSlotsPolicy(path).stages.land;
    return land && land.sustainMin > 0 ? land.sustainMin * 60_000 : null;
  } catch { return null; }
}

/** ALLOC-SIGNAL-GAP-CARRY: emit one carried land signal row while a long land tick is running so stage-signals.jsonl
 *  never crosses signal_max_age_min. Skips when no prior land row exists or a land row was written within `minGapMs`. */
export function recordLandCarriedSignal(
  at: Date = new Date(),
  why = 'land tick in progress',
  opts: { stateRoot?: string; minGapMs?: number } = {},
): boolean {
  const path = stageSignalsPath(opts.stateRoot);
  const rows = readStageSignals(path);
  const policy = liveStageSlotsPolicy();
  if (!policy.stages.land) return false;
  const lastLand = stageSignals(rows, 'land').filter(s => s.source !== 'train').at(-1);
  if (!lastLand) return false;
  const minGap = opts.minGapMs ?? 60_000;
  if (at.getTime() - lastLand.at < minGap) return false;
  const c = carriedSignalOf(rows, 'land', at, why);
  return c ? recordStageSignal(c, { path, keepRows: policy.signalsKeepRows }) : false;
}

const reviewSlotRoot = (): string => process.env.ELANOUS_REVIEW_SLOT_ROOT
  ?? join((require('../../loop-agent/bodies/run-lifecycle-shared.js') as typeof import('../../loop-agent/bodies/run-lifecycle-shared.js')).seatStateRoot(), 'OP', 'review-acp-slots');
const reviewResultsDir = (): string => join((require('../../elanous-config-dir.js') as typeof import('../../elanous-config-dir.js')).getElanousConfigDir(), 'review-results');
/** A saved review that died on a provider overload (the provider's own words in the saved result). */
export const OVERLOAD_RE = /overload|rate.?limit|too many requests|\b429\b|capacity/iu;

/** The review stage's measure since `sinceMs`: reads the ONE review stage ledger (`stage-ledger/review.jsonl` ·
 *  REVIEW-STAGE-ONE-LEDGER) when present; falls back to legacy review-acp-slots + review-results scan otherwise. */
export function measureReviewActivity(sinceMs: number, opts: { slotRoot?: string; resultsDir?: string; stateRoot?: string; nowMs?: number; pidAlive?: (pid: number) => boolean; splitMaxAgeMin?: number } = {}): { inflight: number; done: number; overload: number; waiting?: number; waitMinutes?: readonly number[]; blocked?: number; ledgerOnly?: number } {
  if (!opts.slotRoot && !opts.resultsDir) {
    try {
      const { readGuardianReviewActivityLive } = require('../stage-ledger/review-live.js') as typeof import('../stage-ledger/review-live.js');
      const nowMs = opts.nowMs ?? Date.now();
      const fromLedger = readGuardianReviewActivityLive(opts.stateRoot ?? elanousStateRoot(), sinceMs, nowMs, { ...(opts.pidAlive ? { pidAlive: opts.pidAlive } : {}) });
      if (fromLedger) {
        // REVIEW-WAIT-COUNT-MISMATCH: the split stays the source across the loop's tick gaps (12-10 08:27: a 14-min gap > the 12-min
        // signal age fell back to the ledger's dead rows → «대기 39» again) — fresh = within the KPI window.
        // REVIEW-WAIT-COUNT-MISMATCH: waiting = the review loop's own split (supply it can review · blocked it holds) — a `requested`
        // ledger row outside it (closed/merged PR · superseded head · the land graph moved on) is named `ledgerOnly`, never waiting.
        const split = reviewLoopSplit(opts.stateRoot ?? elanousStateRoot(), nowMs, opts.splitMaxAgeMin ?? liveStageSlotsPolicy().kpiWindowMin);
        if (!split) return fromLedger;
        return { ...fromLedger, waiting: split.supply, waitMinutes: split.supplySince.flatMap((at) => queueAgeMinutes(nowMs, at)),
          blocked: split.blocked, ledgerOnly: Math.max(0, fromLedger.waiting - split.supply - split.blocked) };
      }
    } catch { /* fall back to legacy scan */ }
  }
  let inflight = 0; let done = 0; let overload = 0;
  try { inflight = readdirSync(opts.slotRoot ?? reviewSlotRoot()).filter((n) => /^\d+\.d$/u.test(n)).length; } catch { inflight = 0; }
  try {
    const dir = opts.resultsDir ?? reviewResultsDir();
    for (const n of readdirSync(dir)) {
      if (!/^pr-\d+-[0-9a-f]+\.json$/u.test(n)) continue;
      const f = join(dir, n);
      if (statSync(f).mtimeMs <= sinceMs) continue;
      const text = readFileSync(f, 'utf8');
      const reviewed = (() => { try { return (JSON.parse(text) as { reviewed?: unknown }).reviewed === true; } catch { return false; } })();
      if (reviewed) done++; else if (OVERLOAD_RE.test(text)) overload++;
    }
  } catch { /* no results dir: nothing saved */ }
  return { inflight, done, overload };
}

/** The review loop's fresh wait split (`loop-agents/review-loop/review-loop.json` kpi.split) · null = none within `maxAgeMin`. */
function reviewLoopSplit(stateRoot: string, nowMs: number, maxAgeMin: number): ReturnType<typeof import('../review-loop/index.js').reviewWaitSplitOf> {
  const { reviewWaitSplitOf } = require('../review-loop/index.js') as typeof import('../review-loop/index.js');
  return reviewWaitSplitOf(readJson(join(stateRoot, 'loop-agents', 'review-loop', 'review-loop.json')), nowMs, maxAgeMin);
}

/** The review-mix halves not blocked now · null = the decision could not be read (the review cap holds). */
export function liveReviewUnblocked(stateRoot = elanousStateRoot()): ReviewInput | null {
  try {
    const m = require('../review-mix/live.js') as typeof import('../review-mix/live.js');
    const d = m.liveReviewDecision(1, { stateRoot });
    const ix = require('../review-mix/index.js') as typeof import('../review-mix/index.js');
    return { unblocked: reviewRoomReviewers(d.order, ix.loadReviewMixPolicy().mix) };
  } catch { return null; }
}

/** The reviewers that are review room now: the weighted halves the decision can run · when none is (both halves blocked), the
 *  fallback reviewers the decision routes to instead. REVIEW-CAP-ZERO-1209 (12-09 20:4x P0): terra on a failure streak ⊕ claude-acp
 *  out of accounts → room 0 → the review stage cap 0 («리뷰 계정 여유 0») while gemini-acp — the policy's fallback before grok — could
 *  think. A weight-0 reviewer is still not room while a weighted half runs (it only takes the blocked half's PRs). */
export function reviewRoomReviewers(order: readonly string[], mix: Readonly<Record<string, number>>): string[] {
  const weighted = order.filter((r) => (mix[r] ?? 0) > 0);
  return weighted.length ? weighted : order.filter((r) => !/glm|z-?ai|zhipu/iu.test(r));
}

/** The allocator's own rows before it measures (live tick only): a carried land row while the land tick holds its lock and wrote
 *  nothing in the last minute · one review row (waiting from the land graph's newest row · slots · saved · overload). */
export function recordAllocatorSignals(opts: { now?: Date; stateRoot?: string; busy?: boolean; queuePath?: string } = {}): string[] {
  const now = opts.now ?? new Date();
  const path = stageSignalsPath(opts.stateRoot);
  const rows = readStageSignals(path);
  const out: string[] = [];
  const policy = liveStageSlotsPolicy();
  const lastLand = stageSignals(rows, 'land').filter(s => s.source !== 'train').at(-1);
  if (policy.stages.land && (opts.busy ?? landTickBusy(opts.stateRoot)) && (!lastLand || now.getTime() - lastLand.at >= 60_000)) {
    const c = carriedSignalOf(rows, 'land', now, 'land tick holds the lock');
    if (c && recordStageSignal(c, { path, keepRows: policy.signalsKeepRows })) out.push(`착지 신호 이어 씀(틱 진행 중 · 대기 ${String(c.waiting)})`);
  }
  // LAND-SIGNAL-REFLEX (TWO-TIER-CLOCK slice 2c · 12-09 18:30Z·19:20Z·20:00Z land rows 26–32 min apart → «no-signal» hold): the land
  // tick is a think-lane job that can wait to be dispatched — the allocator (reflex lane) then senses the land pressure itself from
  // the train queue (unparked lines), once per signal period. Unreadable queue = no row («모름», never 0).
  else if (policy.stages.land && (!lastLand || now.getTime() - lastLand.at >= policy.stages.land.sustainMin * 60_000)) {
    const waiting = unparkedQueueLines(opts.queuePath ?? (require('../../land-graph/train/queue.js') as typeof import('../../land-graph/train/queue.js')).landTrainQueuePath(opts.stateRoot ?? elanousStateRoot()));
    if (waiting !== null) {
      const prevLand = (readJson(stageSlotsSnapshotPath(opts.stateRoot)) as { stages?: { land?: { cap?: unknown } } } | null)?.stages?.land?.cap;
      const cap = typeof prevLand === 'number' ? prevLand : (lastLand?.cap ?? policy.stages.land.start);
      if (recordStageSignal({ at: now.toISOString(), stage: 'land', waiting, cap, done: 0, refused: {}, sensed: 'queue' }, { path, keepRows: policy.signalsKeepRows }))
        out.push(`착지 신호 감각(틱 대기 중 · 줄 ${waiting})`);
    }
  }
  if (policy.stages.review) {
    const lastReview = stageSignals(rows, 'review').at(-1);
    const since = lastReview?.at ?? now.getTime() - policy.stages.review.signalMaxAgeMin * 60_000;
    const a = readOnce(`review-activity:${since}`, () => measureReviewActivity(since, { ...(opts.stateRoot ? { stateRoot: opts.stateRoot } : {}), nowMs: now.getTime() }));
    const landRow = [...rows].reverse().find((r) => (r as Record<string, unknown>)?.stage === 'land') as Record<string, unknown> | undefined;
    const waiting = typeof a.waiting === 'number' ? a.waiting : (typeof landRow?.reviewWaiting === 'number' ? landRow.reviewWaiting : 0);
    const prevCap = (readJson(stageSlotsSnapshotPath(opts.stateRoot)) as { stages?: { review?: { cap?: unknown } } } | null)?.stages?.review?.cap;
    const cap = typeof prevCap === 'number' ? prevCap : policy.stages.review.start;
    const split = { ...(typeof a.blocked === 'number' ? { blocked: a.blocked } : {}), ...(typeof a.ledgerOnly === 'number' ? { ledgerOnly: a.ledgerOnly } : {}) };
    if (recordStageSignal({ ...reviewSignalOf({ waiting, inflight: a.inflight, cap, done: a.done, overload: a.overload, waitMinutes: a.waitMinutes }, now), ...split }, { path, keepRows: policy.signalsKeepRows }))
      out.push(`리뷰 신호(대기 ${waiting} · 진행 ${a.inflight} · 끝 ${a.done} · 과부하 ${a.overload}${typeof a.blocked === 'number' ? ` · 루프 보류 ${a.blocked} · 원장 죽은 행 ${a.ledgerOnly ?? 0}` : ''})`);
  }
  return out;
}

export interface StageSlotsMeasure { readonly snapshot: StageSlotsSnapshot; readonly dropped: ReadonlyArray<{ host: string; why: string }>; readonly open: readonly string[]; readonly policy: StageSlotsPolicy }

/** Append-only runtime decisions. Callers are responsible for authenticating the OP/guardian actor. */
export const stageSlotsOverridePath = (root = elanousStateRoot()): string => join(guardianDir(root), 'stage-slots-overrides.jsonl');
export function recordStageSlotsOverride(row: StageSlotsOverride, opts: { stateRoot?: string; now?: Date } = {}): void {
  const now = opts.now ?? new Date();
  const policy = liveStageSlotsPolicy(undefined, opts);
  validateStageSlotsOverride(row, policy, now);
  const path = stageSlotsOverridePath(opts.stateRoot);
  mkdirSync(dirname(path), { recursive: true });
  // Record the admission ceiling so later policy edits cannot reinterpret history.
  appendFileSync(path, `${JSON.stringify({ ...row, admittedCeiling: policy.stages[row.stage]!.ceiling })}\n`);
}
export function liveStageSlotsOverrides(policy: StageSlotsPolicy, stateRoot?: string, now = new Date(), ceilings = liveStageCeilings(policy, stateRoot, now.getTime())): StageSlotsPolicy {
  const path = stageSlotsOverridePath(stateRoot);
  let text: string;
  try { text = readFileSync(path, 'utf8'); } catch { return policy; }
  const rows: unknown[] = [];
  for (const line of text.split('\n')) { try { rows.push(JSON.parse(line)); } catch { /* torn row */ } }
  return applyStageSlotsOverrides(policy, rows, now, ceilings);
}

/** Measure (read only): the land cap ⊕ the remote lane ⊕ the KPI from the live ledgers. */
export function measureStageSlots(opts: { now?: number; stateRoot?: string; ledgerPath?: string; review?: ReviewInput | null; landActiveTick?: ActiveTick | null; recordQueues?: boolean } = {}): StageSlotsMeasure {
  const now = opts.now ?? Date.now();
  const base = withGuardianHeadroom(liveStageSlotsPolicy(undefined, opts));
  const ceilings = liveStageCeilings(base, opts.stateRoot, now);
  const policy = liveStageSlotsOverrides(base, opts.stateRoot, new Date(now), ceilings);
  const land = policy.stages.land;
  const signalRows = readStageSignals(stageSignalsPath(opts.stateRoot));
  const throughput: Partial<Record<'lands_per_hour' | 'greens_per_hour', ThroughputGap>> = {};
  try {
    const t = liveThroughputTargets();
    const m = measuredThroughput(opts.stateRoot ?? elanousStateRoot(), signalRows, now);
    if (m.lands !== null) throughput.lands_per_hour = { measured: m.lands, target: t.landsPerHour };
    if (m.greens !== null) throughput.greens_per_hour = { measured: m.greens, target: t.greensPerHour };
  } catch { /* no targets file → no target link (the pressure rules alone) */ }
  const landActiveTick = opts.landActiveTick === undefined ? landTickInfo(opts.stateRoot) : opts.landActiveTick;
  const testP = policy.stages.test;
  const implP = policy.stages.impl;
  const landHosts = land?.remoteLane ? liveLaneHosts(land.remoteLane.routePurpose, now, policy.snapshotMaxAgeMin, opts.ledgerPath) : [];
  // GUARDIAN-CLAMP-PER-HOST: an overloaded host the guardian clamped gives no room in that stage's lane (a spare host opens instead)
  const hc = { now, ...(opts.stateRoot ? { stateRoot: opts.stateRoot } : {}) };
  const testHosts = withHostClamps('test', testP?.remoteLane ? liveLaneHosts(testP.remoteLane.routePurpose, now, policy.snapshotMaxAgeMin, opts.ledgerPath, true) : landHosts, hc);
  const implHosts = implP?.remoteLane ? (() => { try { return withHostClamps('impl', liveLaneHosts(implP.remoteLane.routePurpose, now, policy.snapshotMaxAgeMin, opts.ledgerPath), hc); } catch { return undefined; } })() : undefined;
  const prev = readJson(stageSlotsSnapshotPath(opts.stateRoot));
  const queues = queueSignals(opts.stateRoot ?? elanousStateRoot(), now, policy, prev);
  for (const row of queues) {
    if (opts.recordQueues && !recordStageSignal(row, { path: stageSignalsPath(opts.stateRoot), keepRows: policy.signalsKeepRows }))
      throw new Error(`Cannot record ${row.stage} demand`);
  }
  const r = stageSlotsTick({ now, policy, signalRows: [...signalRows, ...queues], prev,
    fleetRoom: (() => { try { return liveFleetRoom(now, ledgerInflight(opts.stateRoot ?? elanousStateRoot()), ledgerRunningGoals(opts.stateRoot ?? elanousStateRoot()), undefined, opts.stateRoot); } catch { return 0; } })(), hosts: landHosts, testHosts, ...(implHosts ? { implHosts } : {}), ghShareLeft: land || policy.stages.release ? liveLandGhShareLeft() : null, throughput,
    review: policy.stages.review ? (opts.review === undefined ? liveReviewUnblocked(opts.stateRoot) : opts.review) : null, landActiveTick,
    fast: liveFastWindow(opts.stateRoot ?? elanousStateRoot(), now), ceilings,
    demand: liveStageDemand(policy, opts.stateRoot ?? elanousStateRoot(), now) });
  const dropped = [...(r.lane?.dropped ?? []), ...(r.testLane?.dropped ?? []), ...(r.implLane?.dropped ?? [])];
  const open = [...new Set([...(r.lane?.open ?? []), ...(r.testLane?.open ?? []), ...(r.implLane?.open ?? [])].map((o) => o.host))];
  const { liveJudgeDemand } = require('../gate-desk/judge-fleet.js') as typeof import('../gate-desk/judge-fleet.js');
  const judge = liveJudgeDemand(opts.stateRoot ?? elanousStateRoot(), now);
  const slot = r.snapshot.stages.judge;
  const snapshot = judge && 'blocked' in slot ? { ...r.snapshot,
    line: r.snapshot.line.replace(/judge slots [^·]+/, `judge slots ${slot.prev} → ${judge.cap} `),
    stages: { ...r.snapshot.stages,
    judge: { ...slot, cap: judge.cap, delta: judge.cap - slot.prev, queueDepth: judge.queueDepth,
      signalAgeMin: judge.signalAgeMin, waitP50Min: judge.waitP50Min, lastGoodCap: judge.cap,
      why: `Judge demand ${judge.queueDepth}; admission ${judge.cap}`,
      localRoom: judge.localRoom, oldestAgeMin: judge.oldestAgeMin, requestedCap: judge.requestedCap,
      blocked: judge.blocked ? 'host-room' as const : slot.blocked } } } : r.snapshot;
  return { snapshot, dropped, open, policy };
}

/** GUARDIAN-DEMAND-AWARE: the demand ledgers read every tick (never mail) — the gate desk's scale row
 *  (<stateRoot>/gate-desk/last-scale.json) ⊕ TC's stage table (<stateRoot>/stage-capacity/latest.json · absent until it ships) ·
 *  unreadable → no demand (the signal rows alone). */
export function liveStageDemand(policy: StageSlotsPolicy, stateRoot: string, now = Date.now()): Partial<Record<Stage, StageDemand>> {
  try {
    const { stageDemandOf } = require('./index.js') as typeof import('./index.js');
    return stageDemandOf({ now, policy, deskScale: readJson(join(stateRoot, 'gate-desk', 'last-scale.json')), stageTable: readJson(join(stateRoot, 'stage-capacity', 'latest.json')) });
  } catch { return {}; }
}

/** PIPELINE-RNR-ONE-STREAM: each stage's ceiling_knob value in force (COS desired › the actor's phase table › its policies) — the
 *  op-phase overlay. Unreadable / not a number → the stage keeps its literal ceiling (fail-open). */
export function liveStageCeilings(policy: StageSlotsPolicy, stateRoot?: string, now = Date.now()): Partial<Record<Stage, number>> {
  const out: Partial<Record<Stage, number>> = {};
  for (const [stage, p] of Object.entries(policy.stages) as [Stage, StageSlotsPolicy['stages'][Stage]][]) {
    const k = p?.ceilingKnob;
    if (!k) continue;
    try {
      const v = (require('../op-phase/live.js') as typeof import('../op-phase/live.js')).phasePolicies(k.actor, null, stateRoot, now)[k.name];
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) out[stage] = v;
    } catch { /* literal ceiling */ }
  }
  return out;
}

/** Atomic snapshot write; never throws. */
export function writeStageSlotsSnapshot(s: StageSlotsSnapshot & { stage?: string; actions?: readonly string[] }, path = stageSlotsSnapshotPath()): boolean {
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(`${path}.tmp`, `${JSON.stringify(s, null, 2)}\n`);
    renameSync(`${path}.tmp`, path);
    return true;
  } catch { return false; }
}

export const laneIncidentKey = (host: string): string => `land-lane-host-dropped:${host}`;
/** The eligibility why of a host the guardian took out for its maintenance window (maintStateEvent healthNote). */
export const isMaintenanceDrop = (why: string): boolean => why === 'reserved (maintenance window)' || why.startsWith(GUARDIAN_HOST_CLAMP_WHY);

/** One incident per dropped lane host (kit/incident · idempotent per key) · resolve the key of every host open again. */
export function raiseLaneIncidents(m: Pick<StageSlotsMeasure, 'dropped' | 'open' | 'policy'>, opts: { now?: Date; stateRoot?: string } = {}): string[] {
  const now = opts.now ?? new Date();
  const lines: string[] = [];
  try {
    const k = require('../incident/index.js') as typeof import('../incident/index.js');
    const live = require('../incident/live.js') as typeof import('../incident/live.js');
    const io = live.liveIncidentIo(opts.stateRoot ?? elanousStateRoot(), live.msgStoreMail('GUARDIAN'));
    if (!io) return ['사건 정책 없음(kit/incident policy.yaml) — 레인 호스트 사건 미발행'];
    const severity = m.policy.stages.land?.remoteLane?.incidentSeverity;
    for (const d of m.dropped) {
      // RES-MAINT-WINDOW-ON-BOARD: a planned guardian maintenance window is not an incident — the cap already shrank
      // (hostRoom 0) and the board shows «정비 N · 복귀 HH:MM»; the host returns to the lane when its window ends.
      if (isMaintenanceDrop(d.why)) { lines.push(`계획 정비 ${d.host} — 레인에서 닫음 · 사건 없음 (${d.why})`); continue; }
      const r = k.raise(io, { key: laneIncidentKey(d.host), owner: 'GUARDIAN', ...(severity ? { severity } : {}), by: 'GUARDIAN',
        detail: `원격 착지 레인 호스트 ${d.host} 빠짐 — ${d.why} · 레인에서 닫고 착지 슬롯을 남은 호스트 여유로 줄임 (eln res host · graphs/policies/stage-slots.yaml)` }, now);
      lines.push(`사건 ${laneIncidentKey(d.host)} ${r.outcome}${r.error ? ` (${r.error})` : ''}`);
    }
    for (const h of m.open) if (k.resolve(io, laneIncidentKey(h), { by: 'GUARDIAN', why: `${h} 원격 착지 레인에 다시 열림` }, now)) lines.push(`사건 ${laneIncidentKey(h)} resolved`);
  } catch (e) { lines.push(`사건 실패: ${(e instanceof Error ? e.message : String(e)).slice(0, 120)}`); }
  return lines;
}

export const silenceIncidentKey = (stage: string): string => `stage-signal-silent:${stage}`;

/** One incident per silent wired stage (no signal row for silence.incident_after_min → the stage owner) · resolved when rows return. */
export function raiseSilenceIncidents(snapshot: StageSlotsSnapshot, opts: { now?: Date; stateRoot?: string } = {}): string[] {
  const now = opts.now ?? new Date();
  const lines: string[] = [];
  try {
    const k = require('../incident/index.js') as typeof import('../incident/index.js');
    const live = require('../incident/live.js') as typeof import('../incident/live.js');
    const io = live.liveIncidentIo(opts.stateRoot ?? elanousStateRoot(), live.msgStoreMail('GUARDIAN'));
    if (!io) return ['사건 정책 없음(kit/incident policy.yaml) — 신호 끊김 사건 미발행'];
    for (const [stage, st] of Object.entries(snapshot.stages)) {
      const sil = (st as { silence?: StageSilence }).silence;
      if (!sil) continue;
      const key = silenceIncidentKey(stage);
      if (sil.incident) {
        const r = k.raise(io, { key, owner: sil.owner, severity: sil.severity, by: 'GUARDIAN',
          detail: `${stage} 단계 신호 끊김 ${sil.min === null ? '(행 없음)' : `${sil.min}분`} — 소비자 틱이 신호 행을 안 냄(트리거 멈춤 · 재부팅 뒤 미기동 · 틱 실패). 슬롯은 마지막 정상값/시작값으로 유지 (graphs/policies/stage-slots.yaml stages.${stage}.silence)` }, now);
        lines.push(`사건 ${key} ${r.outcome}${r.error ? ` (${r.error})` : ''}`);
      } else if (k.resolve(io, key, { by: 'GUARDIAN', why: `${stage} 신호 다시 들어옴(${sil.min}분 전)` }, now)) lines.push(`사건 ${key} resolved`);
    }
  } catch (e) { lines.push(`사건 실패: ${(e instanceof Error ? e.message : String(e)).slice(0, 120)}`); }
  return lines;
}

/** Review capacity holds the bounded guardian cap through the configured stale window, then uses policy start. */
export function liveReviewSlots(opts: { now?: number; stateRoot?: string; capOverride?: () => number | null } = {}): ReturnType<typeof reviewSlotsFrom> {
  try {
    const policy = liveStageSlotsPolicy();
    const review = policy.stages.review;
    if (!review) return null;
    if (opts.capOverride) {
      const cap = opts.capOverride();
      if (cap !== null && Number.isSafeInteger(cap) && cap > 0) return { cap, why: 'injected review cap' };
    } else {
      const snapshot = readJson(stageSlotsSnapshotPath(opts.stateRoot));
      const now = opts.now ?? Date.now();
      const fresh = reviewSlotsFrom(snapshot, now, policy.snapshotMaxAgeMin);
      if (fresh) return fresh;
      const measured = reviewSlotsFrom(snapshot, now, Math.max(policy.snapshotMaxAgeMin, review.staleHoldMaxMin ?? 0));
      if (measured) return { ...measured, cap: Math.min(review.ceiling, Math.max(review.floor, measured.cap)) };
    }
    return { cap: Math.min(review.ceiling, Math.max(review.floor, review.start)), why: 'stage-slots policy start' };
  } catch { return null; }
}

/** The land graph's read: the guardian's cap and ratchet host order when fresh · null = stale / absent (the caller keeps its config). */
export function liveLandSlots(opts: { now?: number; stateRoot?: string } = {}): ReturnType<typeof landSlotsFrom> {
  try {
    const policy = liveStageSlotsPolicy();
    if (!policy.stages.land) return null;
    return landSlotsFrom(readJson(stageSlotsSnapshotPath(opts.stateRoot)), opts.now ?? Date.now(), policy.snapshotMaxAgeMin);
  } catch { return null; }
}

/** Test stage (pregate) consumer read: the cap & host order when fresh · lastGoodCap / floor / policy start when stale or absent (never unlimited) · null = test stage unwired. */
export function liveTestSlots(opts: { now?: number; stateRoot?: string } = {}): ReturnType<typeof stageSlotsOrBound> | null {
  return liveDeskStageSlots('test', opts);
}

export function liveDeskStageSlots(stage: 'test' | 'cheap-check', opts: { now?: number; stateRoot?: string } = {}): ReturnType<typeof stageSlotsOrBound> | null {
  try {
    const policy = liveStageSlotsPolicy(stageSlotsPolicyPath(), { stateRoot: opts.stateRoot, now: opts.now });
    const t = policy.stages[stage];
    if (!t) return null;
    // STAGE-SLOTS-TICK-TIMEOUT-BUSY: a stale / absent snapshot bounds the stage (lastGoodCap · floor · policy start) — never null = unlimited.
    const slots = stageSlotsOrBound(readJson(stageSlotsSnapshotPath(opts.stateRoot)), stage, opts.now ?? Date.now(), policy.snapshotMaxAgeMin, t);
    if (stage === 'cheap-check') {
      const movedCount = (() => { try { return movedGateHostSet(resourceFacts().hosts, { stateRoot: opts.stateRoot }).size; } catch { return 0; } })();
      slots.cap = Math.min(t.ceiling, Math.max(t.floor, slots.cap, movedCount));
    }
    return withGuardianClamp(stage, slots, opts);
  } catch { return null; }
}

/** GUARDIAN-FULL-ELAN ladder ② (input cut): the guardian's live clamp on a stage (kit/res-organs stage-clamp.json · its expiry is
 *  the undo) lowers what the consumer reads — GATE-DESK pregate concurrency (test) · DSP hand assignment (impl). No snapshot =
 *  no slots read (the clamp never invents a cap). Fail-open: an unreadable clamp file = the allocator's cap. */
export function withGuardianClamp<T extends { cap: number; hostOrder: string[]; why: string } | null>(stage: string, slots: T, opts: { now?: number; stateRoot?: string } = {}): T {
  if (!slots) return slots;
  try {
    const ro = require('../res-organs/index.js') as typeof import('../res-organs/index.js');
    const root = opts.stateRoot ?? elanousStateRoot(); const now = opts.now ?? Date.now();
    // GUARDIAN-CLAMP-PER-HOST: a clamp never cuts below the stage floor · a clamp whose knob row was reverted / frozen is lifted
    const floor = (() => { try { return liveStageSlotsPolicy().stages[stage as Stage]?.floor ?? 1; } catch { return 1; } })();
    const lifted = clampKnobLifted(root);
    const hosted = ro.applyHostClamps(slots as NonNullable<T>, ro.activeHostClamps(root, now, lifted)[stage] ?? [], floor);
    const c0 = ro.activeClamps(root, now, lifted)[stage];
    const c = typeof c0 === 'number' ? Math.max(floor, c0) : undefined;
    return (typeof c === 'number' && c < hosted.cap ? { ...hosted, cap: c, why: `${hosted.why} · 수호자 입력 줄이기 ${hosted.cap}→${c}` } : hosted) as T;
  } catch { return slots; }
}

/** GUARDIAN-CLAMP-PER-HOST: the guardian's clamp knob rows (kit/elan-ledger · elan/guardian/knobs.jsonl) — a knob whose latest row is
 *  reverted (no effect / harm at verify_at) or frozen no longer holds its clamp. Unreadable ledger = nothing lifted (the expiry still undoes). */
export function clampKnobLifted(stateRoot: string): (knob: string) => boolean {
  try {
    const el = require('../elan-ledger/index.js') as typeof import('../elan-ledger/index.js');
    const latest = new Map<string, string>();
    for (const r of el.readKnobs(el.knobPath(stateRoot, 'GUARDIAN', el.loadElanLedgerPolicy()))) latest.set(r.id, r.status);
    return (knob) => { const s = latest.get(knob); return s === 'reverted' || s === 'frozen'; };
  } catch { return () => false; }
}

/** GUARDIAN-CLAMP-PER-HOST: the allocator's lane read — a host the guardian clamped for this stage gives no room (not routable,
 *  the why says so) so the plan opens a spare host instead of shrinking the stage. */
export function withHostClamps(stage: string, hosts: LaneHost[], opts: { now?: number; stateRoot?: string } = {}): LaneHost[] {
  try {
    const ro = require('../res-organs/index.js') as typeof import('../res-organs/index.js');
    const root = opts.stateRoot ?? elanousStateRoot(); const now = opts.now ?? Date.now();
    const rows = ro.readHostClamps(root).filter(c => c.stage === stage && Date.parse(c.until) > now);
    const lifted = clampKnobLifted(root);
    const live = new Map(rows.filter(c => !(c.knob && lifted(c.knob))).map(c => [c.host, c] as const));
    if (!live.size || hosts.every(h => !h.ok || live.has(h.host))) return hosts;   // every routable host clamped → the stage clamp decides
    return hosts.map(h => { const c = live.get(h.host); return c && h.ok ? { ...h, ok: false, why: `${GUARDIAN_HOST_CLAMP_WHY} ~${c.until.slice(11, 16)}Z (${c.why.slice(0, 60)})` } : h; });
  } catch { return hosts; }
}
export const GUARDIAN_HOST_CLAMP_WHY = 'reserved (guardian host clamp)';

/** Impl stage (hand pool) consumer read: cap & host order when fresh · null when stale/absent. */
export function liveImplSlots(opts: { now?: number; stateRoot?: string } = {}): ReturnType<typeof implSlotsFrom> {
  try {
    const policy = liveStageSlotsPolicy();
    if (!policy.stages.impl) return null;
    return withGuardianClamp('impl', implSlotsFrom(readJson(stageSlotsSnapshotPath(opts.stateRoot)), opts.now ?? Date.now(), policy.snapshotMaxAgeMin), opts);
  } catch { return null; }
}

/** Release stage consumer read: cap when fresh · null when stale/absent. */
export function liveReleaseSlots(opts: { now?: number; stateRoot?: string } = {}): ReturnType<typeof releaseSlotsFrom> {
  try {
    const policy = liveStageSlotsPolicy();
    if (!policy.stages.release) return null;
    return releaseSlotsFrom(readJson(stageSlotsSnapshotPath(opts.stateRoot)), opts.now ?? Date.now(), policy.snapshotMaxAgeMin);
  } catch { return null; }
}

/** The fleet conductor uses the fresh author cap, or the start in policy if stale. */
export function liveAuthorSlots(opts: { now?: number; stateRoot?: string } = {}): ReturnType<typeof authorSlotsFrom> {
  try {
    const policy = liveStageSlotsPolicy();
    if (!policy.stages.author) return null;
    const now = opts.now ?? Date.now();
    const slots = authorSlotsFrom(readJson(stageSlotsSnapshotPath(opts.stateRoot)), now, policy.snapshotMaxAgeMin);
    return slots ?? { cap: policy.stages.author.start, hostOrder: [], why: 'Author slot policy start' };
  } catch { return null; }
}

/** LAND-SIGNAL-REFLEX: lines in the land train queue that are not parked on the repair lane · null = the queue cannot be read. */
export function unparkedQueueLines(path: string): number | null {
  let text: string;
  try { text = readFileSync(path, 'utf8'); } catch { return null; }
  return text.split('\n').filter(l => /^\d+\|/u.test(l) && !(require('../../land-graph/train/queue.js') as typeof import('../../land-graph/train/queue.js')).isRepairParkedNote(l.slice(l.indexOf('|') + 1))).length;
}

/** What the room question reads for every host, read once: each host read the policies and the last 4000 acts of its own, 1.5 s or more for one cap (12-23 21:48). */
function missionRoomRead(now: number, stateRoot = elanousStateRoot()) {
  const { loadReadinessContract } = require('../host-readiness/contract.js') as typeof import('../host-readiness/contract.js');
  const { capacityPolicyPath, parseCapacityPolicy } = require('../resource-facts/capacity.js') as typeof import('../resource-facts/capacity.js');
  const { withOpsValuesText } = require('../ops-values/reader.js') as typeof import('../ops-values/reader.js');
  const contract = loadReadinessContract(), baseFleet = contract.placement?.actions['fleet-goal'];
  const { fleetMeasuredCosts } = require('../gate-desk/placement.js') as typeof import('../gate-desk/placement.js');
  const fleet = baseFleet && fleetMeasuredCosts(baseFleet, now, stateRoot);
  const capacity = parseCapacityPolicy(withOpsValuesText('land-checks-remote.yaml', readFileSync(capacityPolicyPath(), 'utf8'))), floor = capacity.minMemAvailGb ?? 0;
  return { contract, fleet, capacity, floor, gate: liveReadinessGate(now), onboardFailures: readSpotOnboardFailures(onboardStateRoot()) };
}
/** A role label alone is not a mission door. Reuse the readiness evidence gate.
 *  FLEET-IMPL-CAP-PER-HOST-SLOTS: the room is the goals the ready hosts run at once, not the number of hosts. Each host adds
 *  hostBatchLimit, the function admission itself reads · `inflight` = the bodies it runs now, so a full host never lowers the
 *  room of an idle one. With the bodies known, one the measurement already holds is not charged again, as in admission. The per-host load, RAM and gate-core admission still decides every launch. */
export function fleetMissionRoom(facts: ReturnType<typeof resourceFacts>['hosts'], now: number, inflight: Inflight = new Map(), read = missionRoomRead(now), /** as if every host were let in */ closedToo = false): number {
  const { bodyChecksTypes, checksTypesThere, hostBatchLimit, unmeasuredBodies } = require('../gate-desk/placement.js') as typeof import('../gate-desk/placement.js');
  const { contract, fleet, capacity, floor, gate, onboardFailures } = read;
  // A host without the mission bundle still works for the fleet through its own bundle: a spot holds a relay lease and no login.
  return facts.filter(f => closedToo || eligibility(f, 'ta-launch', undefined, gate, now, { onboardFailures }).ok).reduce((sum, f) => {
    const holds = (body: string, bundle = '') => capabilityView(f, now, contract, body).bundles.includes(bundle);   // a body may work from the root disk
    const body = holds('codex-mission', 'B-MISSION') ? 'codex-mission' : holds('child-harness', fleet?.bundle) || closedToo ? 'child-harness' : null;
    const running = inflight.get(f.host) ?? 0, bodies = typeof running === 'number' ? undefined : running;
    const limit = (of: 'codex-mission' | 'child-harness' | 'subagent'): number => hostBatchLimit(fleet!, f, floor, of, bodies?.length ?? running as number,
      bodies && unmeasuredBodies(fleet!, bodies, f.loadAt, capacity.maxFactAgeMin * 60_000),
      checksTypesThere(of, f.preemptible) || !!bodies?.some(r => bodyChecksTypes(r, f.preemptible)));   // not-policy: unit conversion
    // A spot is filled with subagents, so its room is theirs when that is more.
    return sum + (!body ? 0 : fleet?.batches_max && fleet.cores_per_batch ? Math.max(limit(body), f.preemptible && fleet.body_gib?.subagent ? limit('subagent') : 0) : 1);
  }, 0);
}
type RunningBodies = readonly import('../gate-desk/placement.js').RunningBody[];
/** What each host runs: the bodies, or only their count (every one is then charged). */
export type Inflight = ReadonlyMap<string, number | RunningBodies>;
/** Every goal of a batch works in its own body and folder. */
export const bodiesOf = (b: Pick<import('../fleet-conductor/graph-nodes.js').BatchRow, 'goals' | 'resourceBody' | 'at' | 'executionPath' | 'missionDoor'>): RunningBodies =>
  Array.from({ length: Math.max(1, b.goals.length) }, () => ({
    body: b.resourceBody ?? 'ta-pod' as const,
    at: b.at,
    ...(b.executionPath === 'mission' || b.missionDoor !== undefined ? { checksTypes: true } : {}),
  }));
/** Bodies running per host, by the conductor's own definition of an occupied slot. */
export function fleetInflight(ledger: Pick<import('../fleet-conductor/graph-nodes.js').Ledger, 'batches' | 'lent'>): Map<string, RunningBodies> {
  const running = new Map<string, RunningBodies>();
  for (const b of Object.values(ledger.batches)) if (b.state === 'placed' && batchTakesFleetSlot(b)) running.set(b.host, [...running.get(b.host) ?? [], ...bodiesOf(b)]);
  const { lentBodies } = require('../fleet-conductor/seat-lease.js') as typeof import('../fleet-conductor/seat-lease.js');
  for (const [host, bodies] of lentBodies(ledger)) running.set(host, [...running.get(host) ?? [], ...bodies]);
  return running;
}
export function ledgerInflight(stateRoot: string): Inflight {
  const fleet = require('../fleet-conductor/graph-nodes.js') as typeof import('../fleet-conductor/graph-nodes.js');
  const dir = join(stateRoot, 'loop-agents', 'fleet-conductor');
  if (tickReads) return fleetInflight(readOnce(`knob-fleet:${dir}`, () => fleet.readLedger({ dir })));
  // The ledger is 60 MB (12-23) and one placement pass asks this for every host and goal: it is read again only when it was written again.
  let stamp = '';
  try { const s = statSync(fleet.ledgerPath({ dir })); stamp = `${s.ino}:${s.size}:${s.mtimeMs}`; } catch { /* no ledger: read as before */ }
  const held = inflightHeld.get(dir);
  if (stamp && held?.stamp === stamp) return held.running;
  const running = fleetInflight(fleet.readLedger({ dir }));
  if (stamp) inflightHeld.set(dir, { stamp, running });
  return running;
}
const inflightHeld = new Map<string, { stamp: string; running: Inflight }>();
function ledgerRunningGoals(stateRoot: string): number {
  const fleet = require('../fleet-conductor/graph-nodes.js') as typeof import('../fleet-conductor/graph-nodes.js');
  const dir = join(stateRoot, 'loop-agents', 'fleet-conductor');
  const ledger = readOnce(`knob-fleet:${dir}`, () => fleet.readLedger({ dir }));
  return Object.values(ledger.batches).filter(b => b.state === 'placed' && batchTakesFleetSlot(b)).reduce((n, b) => n + b.goals.length, 0);
}
/** The stage room in goals: what runs, plus what the hosts can still take. Work on a host that takes no new
 *  work must not use up the room of the others, so running goals are never compared with the total of the open hosts. */
export function fleetStageRoom(facts: ReturnType<typeof resourceFacts>['hosts'], now: number, inflight: Inflight, runningGoals: number, stateRoot = elanousStateRoot()): number {
  return runningGoals + fleetRoomRows(facts, now, inflight, stateRoot).reduce((free, r) => free + r.free, 0);
}
/** FLEET-ROOM-BY-SERVER: what each server adds to that room, and what closes the ones that add nothing. 12-23 20:06 the cap said «host room 13»,
 *  and nothing told that 19 cloud servers stood at 0 because their image had no proof. */
export interface FleetRoomRow { readonly host: string; readonly runs: number; readonly free: number; readonly why?: string;
  /** Seats it would add if `why` were gone. Absent = it is full, or not measured. */ readonly shut?: number }
export function fleetRoomRows(facts: ReturnType<typeof resourceFacts>['hosts'], now: number, inflight: Inflight, stateRoot = elanousStateRoot()): FleetRoomRow[] {
  const read = missionRoomRead(now, stateRoot);
  return facts.map(f => {
    const at = inflight.get(f.host) ?? 0, runs = typeof at === 'number' ? at : at.length;
    const free = Math.max(0, fleetMissionRoom([f], now, inflight, read) - runs);
    if (free) return { host: f.host, runs, free };
    const open = eligibility(f, 'ta-launch', undefined, read.gate, now, read);
    // An idle processor would open it: then the processor is what is full.
    const why = !open.ok ? open.why : f.ncpu && fleetMissionRoom([{ ...f, load1: 0 }], now, inflight, read) > runs ? 'processor full'
      : !fleetMissionRoom([{ ...f, load1: 0, memAvailGb: Number.MAX_SAFE_INTEGER }], now, new Map(), read) ? 'no body ready for the fleet' : 'memory full';
    // Closed, not full: what it would hold (12-23 21:27: 19 servers without an image proof, about 170 seats).
    const shut = open.ok ? 0 : Math.max(0, fleetMissionRoom([f], now, inflight, read, true) - runs);
    return { host: f.host, runs, free, why, ...(shut ? { shut } : {}) };
  });
}
function liveFleetRoom(now: number, inflight: Inflight, runningGoals: number, facts?: ReturnType<typeof resourceFacts>['hosts'], stateRoot = elanousStateRoot()): number {
  return fleetStageRoom(facts ?? resourceFacts().hosts, now, inflight, runningGoals, stateRoot);
}
/** The stage cap the conductor places under, and the name of the number that set it. `unreadable` is not a cap of 0: the conductor goes on. */
export interface FleetStageCap { readonly cap: number; readonly limit: 'ceiling' | 'host-room' | 'unreadable'; readonly why: string; readonly ceiling?: number;
  /** Read only when the cap stops a tick. */ readonly rooms?: () => FleetRoomRow[] }
/** `facts` replaces the world registry's hosts (scenes). */
export function liveFleetSlots(opts: { now: number; stateRoot: string; inflight?: Inflight; facts?: ReturnType<typeof resourceFacts>['hosts'] }): FleetStageCap {
  try {
    // HOTFIX 12-22 08:0x: opts.now is a number here; the ops-value reader wants a Date (getTime) — passing it threw and
    // the catch below turned every tick into cap 0 (fleet placed 0 since 06:20 KST). Pass only the state root.
    const policy = liveStageSlotsPolicy(undefined, { stateRoot: opts.stateRoot });
    const stage = policy.stages['fleet-impl'];
    if (!stage) return { cap: 0, limit: 'unreadable', why: 'stage-slots.yaml has no fleet-impl stage' };
    const running = ledgerRunningGoals(opts.stateRoot);
    // FLEET-CAP-IS-HOST-ROOM: the room measured now is the only limit under the ceiling. The guardian's table held the same room as it
    // was up to a snapshot ago: 12-23 05:13 it said 8 while the hosts had room for 12, and 89 goals waited for the next tick.
    const inflight = opts.inflight ?? ledgerInflight(opts.stateRoot);
    const room = liveFleetRoom(opts.now, inflight, running, opts.facts, opts.stateRoot);
    const cap = Math.min(stage.ceiling, room);
    return { cap, ceiling: stage.ceiling, limit: room >= stage.ceiling ? 'ceiling' : 'host-room',
      why: `host room ${room} · ceiling ${stage.ceiling}`,
      rooms: () => fleetRoomRows((opts.facts ?? resourceFacts().hosts).filter(f => !f.hq && (f.state ?? 'active') === 'active' && f.health !== 'reserved'), opts.now, inflight, opts.stateRoot) };
  } catch (error) { return { cap: 0, limit: 'unreadable', why: String(error).slice(0, 200) }; }
}

/** STAGE-KNOB-EFFECT-BY-THROUGHPUT: the same window as the applied knob, never queue growth.
 * Fleet batches retain placed/harvested outcomes through the conductor's reader; missing sources stay unmeasured. */
export function liveStageWork(root: string, now: number, policy = liveStageSlotsPolicy(undefined, { stateRoot: root })) {
  return (stage: Stage, since: number): import('../elan-ledger/knob.js').StageReading['work'] | null => {
    const p = policy.stages[stage];
    if (!p) return null;
    const inWindow = (at?: string | null) => !!at && Date.parse(at) > since && Date.parse(at) <= now;
    const outside = (classes: string[]) => classes.length && classes.every(c => c === classes[0]) && policy.outsideFailureClasses?.includes(classes[0]!)
      ? { outsideCause: classes[0] } : {};
    if (stage === 'fleet-impl' || p.demand?.queue === 'fleet') {
      const fleet = require('../fleet-conductor/graph-nodes.js') as typeof import('../fleet-conductor/graph-nodes.js');
      const dir = join(root, 'loop-agents', 'fleet-conductor');
      if (fleet.ledgerReadState({ dir }) !== 'ok') return null;
      const ledger = readOnce(`knob-fleet:${dir}`, () => fleet.readLedger({ dir }));
      const matches = (id: string, b: typeof ledger.batches[string]) => p.demand?.jobKind === '*' || (b.goalKinds?.[id] ?? ledger.goals[id]?.kind) === p.demand?.jobKind;
      let running = 0; const classes: string[] = [];
      for (const b of Object.values(ledger.batches)) {
        if (Date.parse(b.at) > now) continue;
        if (b.state === 'placed') running += b.goals.filter(id => matches(id, b) && !b.outcomes?.some(o => o.goal === id)).length;
        if (inWindow(b.finishedAt)) for (const o of b.outcomes ?? []) if (matches(o.goal, b)) classes.push(o.failureClass ?? o.class);
      }
      return { running, finished: classes.length, ...outside(classes) };
    }
    if (stage === 'rail') {
      const rail = require('../stage-ledger/rail.js') as typeof import('../stage-ledger/rail.js');
      const { stageLedgerPath } = require('../stage-ledger/index.js') as typeof import('../stage-ledger/index.js');
      if (!existsSync(stageLedgerPath(root, 'rail'))) return null;
      const rows = rail.projectRail(rail.readRailRows(root)).entries;
      return { running: rows.filter(r => r.outcome === 'open' && Date.parse(r.requestedAt) <= now).length,
        finished: rows.filter(r => inWindow(r.endedAt)).length };
    }
    const kind = stage === 'test' ? 'pregate-light' : stage === 'land' ? 'land-run' : p.demand?.jobKind;
    if (kind) {
      const desk = require('../gate-desk/live.js') as typeof import('../gate-desk/live.js');
      const { isInfraOutcome } = require('../gate-desk/index.js') as typeof import('../gate-desk/index.js');
      const store = desk.liveDeskStore(root);
      if (!existsSync(join(store.root, 'jobs'))) return null;
      const jobs = readOnce(`knob-jobs:${root}`, () => store.list()).filter(j => j.kind === kind);
      const ended = jobs.filter(j => inWindow(j.endedAt));
      return { running: jobs.filter(j => j.status === 'running').length, finished: ended.length,
        ...outside(ended.map(j => isInfraOutcome(j) ? 'infra' : j.status)) };
    }
    const signals = readStageSignals(stageSignalsPath(root)) as Array<{ stage?: string; at?: string; done?: number; inflight?: number; running?: number; refused?: Record<string, number> }>;
    const rows = signals.filter(r => r.stage === stage && r.at && Date.parse(r.at) <= now).sort((a, b) => Date.parse(a.at!) - Date.parse(b.at!));
    const last = rows.at(-1);
    if (!last || now - Date.parse(last.at!) > p.signalMaxAgeMin * 60_000) return null;
    const running = last.inflight ?? last.running;
    if (typeof running !== 'number' || !Number.isFinite(running) || running < 0) return null;
    const window = rows.filter(r => inWindow(r.at));
    const done = window.reduce((n, r) => n + (r.done ?? 0), 0);
    const failures = window.flatMap(r => Object.entries(r.refused ?? {}).filter(([, n]) => n > 0));
    return { running, finished: done + failures.reduce((n, [, count]) => n + count, 0),
      ...(done === 0 ? outside(failures.map(([cls]) => cls)) : {}) };
  };
}
