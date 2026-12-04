// WORKER-UNIFY-V2 census (§19-8 · SUPERVISE-VIA-WORKER-REGISTRY · 대표 12-03 «워커 통합 = 배정 경로 하나 · 원장 하나 · KPI 하나»).
//
// S: #42183 gave every worker one profile row (observed brain · billing · host · heartbeat · stall). DSP-TO-ELAN discovery gave
//    the VM hands bound only as seat-registry rows (`target els:<pane>` on gcp3/aws2) a state. The nexus worker registry holds
//    harness children · Elans · missions · Pod tabs · TA runs.
// C: each supervisor still joins these itself — hand-steward joins pool ⊕ discovery, the guardian joins discovery alone
//    and took max(pool idle, seen idle), op-pulse / op-next-action / world-lens / throughput read
//    the pool alone (VM hands invisible), the run doctor reads registry rows alone. 12-03: DSP said idle_hands_with_ready_cells
//    0 while 15 hands on mbp/minih idled; ACP hands were not told apart by brain.
// Q: one call that every supervisor can read the same way — every worker, one idle count, one KPI row, one assignment order?
// A: this census. `buildWorkerCensus` is pure (hand pool ⊕ discovery ⊕ registry rows → profiles ⊕ KPI ⊕ assignable order);
//    `liveWorkerCensus` is the one live join (the same pane listing feeds the pool and the discovery — never two reads that
//    disagree). No ledger of its own; the order of billings to spend first is policy (worker-fleet.yaml profile.assign_order).
//
// 세 얼굴: 관측 = `eln work workers [--json]` (one KPI line ⊕ one row per worker) · 판단 근거 = profile policy (brain → billing ·
//          pacing) ⊕ assign_order · 수복과 인계 = a host whose panes were not listed is `unobserved` (counted apart — never idle,
//          never silently dropped) · an unreadable source contributes nothing (fewer facts, never a throw).

import { existsSync, readFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';
import type { Discovery } from '../kit/elan-resident/discovery.js';
import {
  bucketOf, idleWorkers, isAssignableBody, isIdleWorker, isLiveWorker, workerProfilePolicyPath, workerProfiles,
  type HandFacts, type RegistryFacts, type WorkerPacing, type WorkerBilling, type WorkerCounts, type WorkerProfile, type WorkerProfilePolicy,
} from './profile.js';
import { orderWorkers } from './assign.js';

/** A hand-pool row as the census reads it (seat/hand-pool.ts HandPoolEntry, structural). */
export type CensusHand = HandFacts;

export type CensusCounts = WorkerCounts;

export interface WorkerKpi {
  /** Live workers (ended registry rows · hands without a pane are not counted). */
  readonly workers: number;
  /** THE idle count — profile.ts isIdleWorker (a hand · an ACP harness child · idle · no cell · not stalled). The byBody /
   *  byBrain / byHost idle columns are the same predicate, so they always sum to this. */
  readonly idle: number;
  readonly working: number;
  readonly stalled: number;
  /** Idle-state but not assignable (holds a cell · a body profile.assignable does not name). workers = idle+working+stalled+parked. */
  readonly parked: number;
  readonly needsApproval: number;
  /** Bound to a host whose pane listing did not answer — not idle, not gone. */
  readonly unobserved: number;
  readonly byBody: Readonly<Record<string, CensusCounts>>;
  /** `<family>/<billing>` (acp:claude/subscription · grok/subscription · unknown/unknown …). */
  readonly byBrain: Readonly<Record<string, CensusCounts>>;
  readonly byHost: Readonly<Record<string, CensusCounts>>;
}

export interface WorkerCensus {
  readonly profiles: readonly WorkerProfile[];
  readonly unobserved: readonly { readonly seat: string; readonly host: string }[];
  readonly kpi: WorkerKpi;
  /** Idle workers in the order a cell should go to them (assign_order billings first · then longest idle · then id). */
  readonly assignable: readonly WorkerProfile[];
  /** A source (pool · discovery · registry) that could not be read this call — never folded into 0, so a supervisor can
   *  tell «no workers» apart from «this join is unknown this call» (12-03: census read failure silently read as idle_hands=0). */
  readonly sourceErrors: readonly string[];
  /** The assignable rule the census was counted with — a supervisor deriving a KPI from these profiles counts with the same one. */
  readonly policy: Pick<WorkerProfilePolicy, 'assignable'> | null;
  /** The ONE federation pane listing this census joined (null = it did not answer) — a supervisor that needs a pane's own facts
   *  (status · activity · last event) looks them up here by address, never by a second listing. Not part of `--json`. */
  readonly panes?: readonly Readonly<Record<string, unknown>>[] | null;
}

/** assignOrder = profile.assign_order · familyOrder = assign.family_order (WORKER-UNIFY-ONE-DOOR · absent = billing only). */
export interface CensusPolicy { readonly assignOrder: readonly WorkerBilling[]; readonly familyOrder?: readonly string[] }
const BILLINGS: readonly WorkerBilling[] = ['subscription', 'flat', 'metered'];

/** Parse `profile.assign_order` — a non-empty list of distinct billings. Every problem is listed. */
export function parseCensusPolicy(text: string): { policy: CensusPolicy | null; errors: string[] } {
  const errors: string[] = [];
  let order: unknown;
  let families: unknown;
  try {
    const doc = parseYaml(text) as { profile?: { assign_order?: unknown }; assign?: { family_order?: unknown } } | null;
    order = doc?.profile?.assign_order;
    families = doc?.assign?.family_order;
  }
  catch (error) { errors.push(`worker-fleet profile.assign_order: ${error instanceof Error ? error.message : String(error)}`); }
  const list = Array.isArray(order) ? order : [];
  if (!Array.isArray(order) || list.length === 0) errors.push('profile.assign_order: a non-empty list is required');
  list.forEach((b, i) => { if (!BILLINGS.includes(b as WorkerBilling)) errors.push(`profile.assign_order[${i}]: one of ${BILLINGS.join('|')}`); });
  if (new Set(list).size !== list.length) errors.push('profile.assign_order: each billing once');
  const familyOrder = Array.isArray(families) ? families.filter((f): f is string => typeof f === 'string') : [];
  return errors.length ? { policy: null, errors } : { policy: { assignOrder: list as WorkerBilling[], ...(familyOrder.length ? { familyOrder } : {}) }, errors };
}

export function loadCensusPolicy(path = workerProfilePolicyPath()): CensusPolicy | null {
  try { return existsSync(path) ? parseCensusPolicy(readFileSync(path, 'utf8')).policy : null; } catch { return null; }
}

const up = (s: string): string => s.trim().toUpperCase();

/**
 * Fold the discovery into the pool rows: a pool row with no pane takes the discovered pane's state ⊕ host ⊕ brain (a cell it
 * owns keeps it working); a seat the pool lacks joins as a hand. Same rule as kit/elan-resident mergeDiscovered — kept here
 * on HandFacts so the brain and host ride along.
 */
export function foldDiscovered(hands: readonly CensusHand[], d: Discovery | null): CensusHand[] {
  const out = [...hands];
  for (const w of d?.found ?? []) {
    const i = out.findIndex((h) => up(h.seat) === w.seat);
    if (i >= 0 && out[i]!.state !== 'no-pane') continue;
    const prev = i >= 0 ? out[i] : undefined;
    const next: CensusHand = {
      ...(prev ?? {}), seat: w.seat, home: prev?.home ?? '', state: prev?.cell ? 'working' : w.state, host: w.host,
      ...(w.model ? { model: w.model } : {}), ...(w.since !== undefined ? { since: w.since } : {}), address: w.address,
      ...(w.stalled ? { stalled: true } : {}),
    };
    if (i >= 0) out[i] = next; else out.push(next);
  }
  return out;
}

function bump(table: Record<string, CensusCounts>, key: string, bucket: keyof CensusCounts): void {
  (table[key] ??= { idle: 0, working: 0, stalled: 0, parked: 0 })[bucket] += 1;
}

export function workerKpi(profiles: readonly WorkerProfile[], unobserved: number, policy: Pick<WorkerProfilePolicy, 'assignable'> | null): WorkerKpi {
  const byBody: Record<string, CensusCounts> = {};
  const byBrain: Record<string, CensusCounts> = {};
  const byHost: Record<string, CensusCounts> = {};
  const total: CensusCounts = { idle: 0, working: 0, stalled: 0, parked: 0 };
  const alive = profiles.filter(isLiveWorker);
  for (const p of alive) {
    const b = bucketOf(p, policy);
    total[b] += 1;
    bump(byBody, p.body, b);
    bump(byBrain, `${p.brain?.family ?? 'unknown'}/${p.brain?.billing ?? 'unknown'}`, b);
    bump(byHost, p.host ?? 'local', b);
  }
  return {
    workers: alive.length,
    idle: total.idle,
    working: total.working,
    stalled: total.stalled,
    parked: total.parked,
    needsApproval: alive.filter((p) => p.state === 'needs-approval').length,
    unobserved,
    byBody, byBrain, byHost,
  };
}

/** The assignment order over the ONE idle set — the door's order (src/worker/assign.ts orderWorkers: billing in policy order ·
 *  then brain family · an idle subscription window is spent before a metered token) over idle longest first · then id. A
 *  brain no rule names is metered (profile policy) — last. No policy = idle longest first only. */
export function assignableOrder(idle: readonly WorkerProfile[], since: ReadonlyMap<string, number>, policy: CensusPolicy | null): WorkerProfile[] {
  const byIdle = [...idle].sort((a, b) => (since.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (since.get(b.id) ?? Number.MAX_SAFE_INTEGER) || a.id.localeCompare(b.id));
  return policy ? orderWorkers(byIdle, { assignOrder: policy.assignOrder, familyOrder: policy.familyOrder ?? [] }) : byIdle;
}

/** Pure: hand pool ⊕ discovery ⊕ registry rows → one census. */
export function buildWorkerCensus(input: {
  readonly hands: readonly CensusHand[];
  readonly discovery: Discovery | null;
  readonly registry: readonly RegistryFacts[];
  readonly policy: WorkerProfilePolicy | null;
  readonly census: CensusPolicy | null;
  readonly now: number;
  readonly sourceErrors?: readonly string[];
  readonly panes?: readonly Readonly<Record<string, unknown>>[] | null;
}): WorkerCensus {
  const hands = foldDiscovered(input.hands, input.discovery);
  const profiles = workerProfiles({ hands, registry: input.registry, policy: input.policy, now: input.now });
  const unobserved = (input.discovery?.unobserved ?? []).filter((u) => !hands.some((h) => up(h.seat) === u.seat && h.state !== 'no-pane'));
  // idle since: a hand's pane state change · a registry worker's (ACP harness child) last write — the moment it went idle.
  const since = new Map<string, number>(profiles.filter((p) => p.body !== 'hand' && p.heartbeatAt !== null).map((p) => [p.id, p.heartbeatAt!] as const));
  for (const h of hands) if (h.since !== undefined) since.set(up(h.seat), h.since);
  return {
    profiles,
    unobserved,
    kpi: workerKpi(profiles, unobserved.length, input.policy),
    assignable: assignableOrder(idleWorkers(profiles, input.policy), since, input.census),
    sourceErrors: input.sourceErrors ?? [],
    policy: input.policy ? { assignable: input.policy.assignable } : null,
    ...(input.panes !== undefined ? { panes: input.panes } : {}),
  };
}

/** The census sources that carry the hands (the pane listing · the hand pool · the ledger join): a fault in one = the hands are
 *  UNKNOWN this call (DSP · GUARDIAN · RUN-DOCTOR all read «모름»), never «no hands» — one definition for every supervisor. */
export const HAND_SOURCES: readonly string[] = ['liveWorkerLedgers', 'federationPaneRows', 'liveHandPool'];
export const handsUnknown = (c: Pick<WorkerCensus, 'sourceErrors'>): boolean => c.sourceErrors.some((e) => HAND_SOURCES.some((s) => e.startsWith(`${s}:`)));

/** One hand as a supervisor's hand view (DSP Hand · structural): idle ONLY when the census' one idle predicate says so
 *  (profile.ts isIdleWorker — a stalled pane or a hand holding a cell is not idle) · a seat whose host did not list = unobserved. */
export interface CensusHandView {
  readonly seat: string;
  readonly state: 'idle' | 'working' | 'no-pane';
  readonly since?: number;
  readonly judge?: boolean;
  readonly cell?: string;
  readonly runtime?: string;
  readonly host?: string;
  readonly model?: string;
  readonly pacedBy?: WorkerPacing;
  readonly unobserved?: boolean;
}

/** The census' hand rows as hand views (pure) — the one mapping every supervisor that pairs hands reads. */
export function censusHandViews(c: Pick<WorkerCensus, 'profiles' | 'unobserved' | 'policy'>, isJudge: (seat: string) => boolean, runtimeOf: (seat: string) => string | undefined): CensusHandView[] {
  const unobserved = new Set(c.unobserved.map((u) => up(u.seat)));
  return c.profiles.filter((p) => p.body === 'hand').map((p): CensusHandView => {
    const runtime = runtimeOf(p.id);
    return {
      seat: p.id,
      state: p.state === 'no-pane' ? 'no-pane' : isIdleWorker(p, c.policy) ? 'idle' : 'working',
      ...(p.since !== undefined ? { since: p.since } : {}),
      ...(isJudge(p.id) ? { judge: true } : {}),
      ...(p.cell ? { cell: p.cell } : {}),
      ...(runtime ? { runtime } : {}),
      ...(p.host ? { host: p.host } : {}),
      ...(p.brain ? { model: p.brain.model, pacedBy: p.brain.pacedBy } : {}),
      ...(p.state === 'no-pane' && unobserved.has(p.id) ? { unobserved: true } : {}),
    };
  });
}

/** One line for logs, KPI rows and the CLI head. */
export function formatKpiLine(k: WorkerKpi): string {
  const brains = Object.entries(k.byBrain).sort(([a], [b]) => a.localeCompare(b))
    .map(([key, c]) => `${key} ${c.idle}/${c.working}/${c.stalled}/${c.parked}`).join(' · ');
  return `workers ${k.workers} · idle ${k.idle} · working ${k.working} · stalled ${k.stalled} · parked ${k.parked}`
    + ` · needs-approval ${k.needsApproval} · unobserved ${k.unobserved}${brains ? ` · brain idle/working/stalled/parked: ${brains}` : ''}`;
}

/**
 * «일하는 손 비율» (대표 CROWN-20261203-1700 · A = DSP · C = RUN-DOCTOR · GUARDIAN) — over the workers that can take a cell
 * (profile.assignable bodies: hands · ACP harness children):
 *   ratio = working / (working + idle-with-ready-work + stalled)
 * idle-with-ready-work = min(idle, ready cells) — an idle hand with nothing ready is not a loss. A stalled hand is in the
 * denominator: it is a hand that should be working (the run doctor's share of the loss). The loss is split by cause so each
 * owner reads its own share: assign (idle next to ready work → DSP) · stall (→ RUN-DOCTOR) · supply (ready cells no idle
 * hand can take → GUARDIAN · never lowers the ratio — it is the next hand to add, not a hand lost).
 * Nothing to measure (no working, no idle-with-work, no stalled) = ratio null (unknown — never a fake 1 or 0).
 */
export interface WorkingHandsKpi {
  readonly ratio: number | null;
  readonly working: number;
  readonly idleWithWork: number;
  readonly stalled: number;
  readonly idle: number;
  readonly ready: number;
  readonly causes: { readonly assign: number; readonly stall: number; readonly supply: number };
  /** cause → its owner (the facet a breach names) */
  readonly owners: { readonly assign: 'DSP'; readonly stall: 'RUN-DOCTOR'; readonly supply: 'GUARDIAN' };
}
export function workingHandsKpi(profiles: readonly WorkerProfile[], ready: number, policy: Pick<WorkerProfilePolicy, 'assignable'> | null): WorkingHandsKpi {
  const c: CensusCounts = { idle: 0, working: 0, stalled: 0, parked: 0 };
  for (const p of profiles) if (isLiveWorker(p) && isAssignableBody(p, policy)) c[bucketOf(p, policy)] += 1;
  const r = Math.max(0, ready);
  const idleWithWork = Math.min(c.idle, r);
  const den = c.working + idleWithWork + c.stalled;
  return {
    ratio: den === 0 ? null : Math.round((c.working / den) * 1000) / 1000,
    working: c.working, idleWithWork, stalled: c.stalled, idle: c.idle, ready: r,
    causes: { assign: idleWithWork, stall: c.stalled, supply: Math.max(0, r - c.idle) },
    owners: { assign: 'DSP', stall: 'RUN-DOCTOR', supply: 'GUARDIAN' },
  };
}

/** The KPI over a census (its own assignable rule). */
export const censusWorkingHands = (c: Pick<WorkerCensus, 'profiles' | 'policy'>, ready: number): WorkingHandsKpi => workingHandsKpi(c.profiles, ready, c.policy);

export function formatWorkingHandsLine(k: WorkingHandsKpi): string {
  return `일하는 손 비율 ${k.ratio === null ? '?' : k.ratio} (일함 ${k.working} · 일 두고 쉼 ${k.idleWithWork}→DSP · 멈춤 ${k.stalled}→RUN-DOCTOR · 손 모자람 ${k.causes.supply}→GUARDIAN)`;
}

/**
 * The one live join. The pane listing is read ONCE and feeds both the hand pool and the discovery (a VM hand bound as a
 * registry row is one worker, not «no pane» in one view and idle in another). Every source fails soft.
 */
export async function liveWorkerCensus(opts: { readonly now?: number } = {}): Promise<WorkerCensus> {
  const now = opts.now ?? Date.now();
  const { effectiveInstanceRoot } = require('../instance/resolve.js') as typeof import('../instance/resolve.js');
  const { liveWorkerLedgers } = require('../kit/elan-resident/live.js') as typeof import('../kit/elan-resident/live.js');
  const { discoverWorkers } = require('../kit/elan-resident/discovery.js') as typeof import('../kit/elan-resident/discovery.js');
  const { liveHandPool } = require('../seat/hand-pool-live.js') as typeof import('../seat/hand-pool-live.js');
  const { loadWorkerProfilePolicy } = require('./profile.js') as typeof import('./profile.js');
  const sourceErrors: string[] = [];
  const fault = (source: string, error: unknown): void => { sourceErrors.push(`${source}: ${error instanceof Error ? error.message : String(error)}`); };
  let ledgers: Awaited<ReturnType<typeof liveWorkerLedgers>> = { registry: [], panes: null };
  try { ledgers = await liveWorkerLedgers(effectiveInstanceRoot()); } catch (error) { fault('liveWorkerLedgers', error); }
  if (ledgers.panes === null) fault('federationPaneRows', 'the federation pane listing did not answer');
  let pool: CensusHand[] = [];
  try { pool = await liveHandPool({ now, ...(ledgers.panes ? { panes: ledgers.panes } : {}) }); } catch (error) { fault('liveHandPool', error); pool = []; }
  // a pane that reported no model: the seat-model directive names the brain (desired — brainFrom «directive»), so a census row
  // never shows «brain -» for a hand whose directive is known (12-03: 50 of 64 workers read unknown/unknown).
  try {
    const { readSeatModelDirective } = require('../seat/model-by-difficulty.js') as typeof import('../seat/model-by-difficulty.js');
    const root = effectiveInstanceRoot();
    pool = pool.map((h) => {
      if (h.model) return h;
      const m = (() => { try { return readSeatModelDirective(root, up(h.seat))?.model; } catch { return undefined; } })();
      return m ? { ...h, directiveModel: m } : h;
    });
  } catch (error) { fault('readSeatModelDirective', error); }
  const poolSeats = new Set(pool.map((h) => up(h.seat)));
  const discovery = discoverWorkers({ registry: ledgers.registry, panes: ledgers.panes,
    live: new Set(pool.filter((h) => h.state !== 'no-pane').map((h) => up(h.seat))), isWorker: (s) => poolSeats.has(s) });
  let registry: RegistryFacts[] = [];
  try {
    const { WorkerRegistryStore } = require('../nexus/worker-registry/store.js') as typeof import('../nexus/worker-registry/store.js');
    const { nexusRootDir } = require('../nexus/paths.js') as typeof import('../nexus/paths.js');
    const { join } = require('node:path') as typeof import('node:path');
    const path = join(nexusRootDir(), 'worker-registry.sqlite');
    if (existsSync(path)) {
      const store = new WorkerRegistryStore(path);
      try {
        registry = store.db.transaction(() => store.listWorkers().map(row => ({
          ...row, stateSince: store.stateSince(row.id, row.actualState),
        })))();
      } finally { store.close(); }
    }
  } catch (error) { fault('WorkerRegistryStore', error); registry = []; }
  return buildWorkerCensus({ hands: pool, discovery, registry, policy: loadWorkerProfilePolicy(), census: loadCensusPolicy(), now, sourceErrors,
    panes: ledgers.panes as readonly Readonly<Record<string, unknown>>[] | null });
}
