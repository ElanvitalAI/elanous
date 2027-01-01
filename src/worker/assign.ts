// WORKER-UNIFY-ONE-DOOR (§19-8 남은 틈 ⑦ · 대표 12-03 22:1x «워커 통합 구현») — the ONE assignment door.
//
// S: three doors hand work to workers — DSP (hand-steward → claimFor → `eln work next` pull/claim), the worker fleet spawn
//    (#42221 · claude:/agy: brains on params.model) and `eln agent mission` (agent-mission PTY backends codex/claude/agy/grok).
//    The census (#42222 liveWorkerCensus) already says who is idle and in which billing order.
// C: each door picks and records on its own. The pull door checked the nexus writer lease only AFTER it had swapped the
//    checklist owner, so every hand that ranked a lease-held cell first tried it, lost it and logged it — 12-03: 148 lost
//    claims «lease-held» piled on WF2G-EXECUTE / RLA-SUPERVISOR-ARG-GRAPH. A lease whose holder died stayed until the 45-min
//    silence ran out. The fleet refused an ACP runtime with no params.model instead of picking a brain; a mission left no row
//    that said which brain took which goal. «Who is doing what» had no one place.
// Q: one door — one pick (census idle set → billing → family) · one offer rule (never a lease-held / umbrella cell) · one
//    lease row naming worker ⊕ brain ⊕ host ⊕ door · one stale-lease release — that every caller goes through?
// A: this file. Pure core (orderWorkers · offerable · staleLeases · planAssignments · spawnBrain) ⊕ two doors over it:
//    `claimCell` (sync — the pull door, where the caller IS the worker) and `assignWork` (async — pick ⊕ lease ⊕ backend:
//    wake an idle worker · fleet spawn · mission). The ledger is the existing nexus cell-writer lease (no new ledger): the row
//    gains `assignment {worker, brain, host, door}`; `assignmentsNow` reads «who is doing what» from it.
//
// 세 얼굴: 관측 = the lease row (cell-writer-leases.jsonl · `eln work leases`) ⊕ the door's refusal line (never-offer ·
//          lease-held · no-worker · backend-failed) · 판단 근거 = worker-fleet.yaml profile.assign_order ⊕ assign.* (rules,
//          no LLM) · 수복과 인계 = a stale lease (holder gone · idle past holder_idle_min) is closed by the door before it offers
//          cells · a backend that fails releases the lease it took (the cell is offered again, never stranded) · a census
//          read error never releases a holder based on census absence.

import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { hostname } from 'node:os';
import { parse as parseYaml } from 'yaml';
import {
  acquireLease, activeLease, activeWipSeats, foldLeases, reclaimSilentWriter, recordLeaseReceipt, releaseLease,
  type CellWriterLease, type LeaseAssignment, type LeaseStore,
} from '../nexus/cell-writer-lease.js';
import { bodyTakes, parseWorkerProfilePolicy, workerProfilePolicyPath, type AssignableRule, type WorkerBilling, type WorkerBody, type WorkerProfile } from './profile.js';
import { lookupLlmTierSpec, parseTierArg, TIER_PROVIDERS, type LlmTierProvider } from '../model-tier/llm-tier-map.js';

export type AssignDoor = 'hand-pull' | 'dsp-hand-turn' | 'fleet-spawn' | 'mission' | 'door';
export type AssignBackend = 'wake' | 'fleet' | 'mission';

export interface SpawnBrain { readonly family: string; readonly model: string; readonly missionBackend: string }

export interface AssignPolicy {
  /** profile.assign_order — billings first. */
  readonly assignOrder: readonly WorkerBilling[];
  /** assign.family_order — within one billing. */
  readonly familyOrder: readonly string[];
  readonly neverOffer: readonly string[];
  readonly holderIdleMin: number;
  readonly releaseGoneHolder: boolean;
  /** assign.stale_lease.gone_grace_min — a lease younger than this is never «holder-gone» (the census may not list it yet). */
  readonly goneGraceMin: number;
  /** assign.spawn_brains, in family_order (families without a spawn brain are not listed). */
  readonly spawnBrains: readonly SpawnBrain[];
  /** WORKER-ASSIGNABLE-ALL-BODIES — profile.assignable (body ⊕ fit kinds ⊕ max_active). Absent = no per-body fit/cap (the census
   *  idle set alone decides, as before). */
  readonly assignable?: readonly AssignableRule[];
}

const BILLINGS: readonly WorkerBilling[] = ['subscription', 'flat', 'metered'];
const MIN = 60_000; // not-policy: unit conversion (ms per minute)

const strList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map((x) => x.trim()) : []);

/** Parse worker-fleet.yaml `profile.assign_order` ⊕ `assign:`. Every problem is listed; an invalid block is no policy. */
export function parseAssignPolicy(text: string): { policy: AssignPolicy | null; errors: string[] } {
  const errors: string[] = [];
  let doc: { profile?: { assign_order?: unknown }; assign?: Record<string, unknown> } = {};
  try { doc = (parseYaml(text) ?? {}) as typeof doc; } catch (error) { errors.push(`worker-fleet: ${error instanceof Error ? error.message : String(error)}`); }
  const order = strList(doc.profile?.assign_order);
  if (order.length === 0) errors.push('profile.assign_order: a non-empty list is required');
  order.forEach((b, i) => { if (!BILLINGS.includes(b as WorkerBilling)) errors.push(`profile.assign_order[${i}]: one of ${BILLINGS.join('|')}`); });
  const a = (doc.assign && typeof doc.assign === 'object' ? doc.assign : null);
  if (!a) errors.push('assign: missing');
  const familyOrder = strList(a?.family_order);
  if (familyOrder.length === 0) errors.push('assign.family_order: a non-empty list is required');
  if (new Set(familyOrder).size !== familyOrder.length) errors.push('assign.family_order: each family once');
  const neverOffer = strList(a?.never_offer);
  const stale = (a?.stale_lease && typeof a.stale_lease === 'object' ? a.stale_lease : {}) as Record<string, unknown>;
  const idle = stale.holder_idle_min;
  if (typeof idle !== 'number' || !Number.isFinite(idle) || idle <= 0) errors.push('assign.stale_lease.holder_idle_min: a positive number is required');
  if (typeof stale.release_gone_holder !== 'boolean') errors.push('assign.stale_lease.release_gone_holder: true|false is required');
  const grace = stale.gone_grace_min;
  if (typeof grace !== 'number' || !Number.isFinite(grace) || grace < 0) errors.push('assign.stale_lease.gone_grace_min: a number ≥ 0 is required');
  const raw = (a?.spawn_brains && typeof a.spawn_brains === 'object' ? a.spawn_brains : {}) as Record<string, unknown>;
  const spawnBrains: SpawnBrain[] = [];
  for (const [family, v] of Object.entries(raw)) {
    const r = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
    // the model is the tier SSOT for provider × tier (never a literal in the policy) with the ACP prefix in front.
    const provider = typeof r.provider === 'string' ? r.provider.trim() : '';
    const tier = typeof r.tier === 'string' ? parseTierArg(r.tier) : undefined;
    const prefix = typeof r.prefix === 'string' ? r.prefix : '';
    const known = (TIER_PROVIDERS as readonly string[]).includes(provider);
    if (!known) errors.push(`assign.spawn_brains.${family}.provider: one of ${TIER_PROVIDERS.join('|')}`);
    if (!tier) errors.push(`assign.spawn_brains.${family}.tier: a tier name (budget|balanced|better|best|loaded)`);
    const model = known && tier ? `${prefix}${lookupLlmTierSpec(provider as LlmTierProvider, tier).model}` : '';
    const missionBackend = typeof r.mission_backend === 'string' ? r.mission_backend.trim() : '';
    if (!missionBackend) errors.push(`assign.spawn_brains.${family}.mission_backend: required`);
    if (!familyOrder.includes(family)) errors.push(`assign.spawn_brains.${family}: not in assign.family_order`);
    spawnBrains.push({ family, model, missionBackend });
  }
  spawnBrains.sort((x, y) => familyOrder.indexOf(x.family) - familyOrder.indexOf(y.family));
  const profile = parseWorkerProfilePolicy(text);
  errors.push(...profile.errors);
  const assignable = profile.policy?.assignable ?? [];
  return errors.length ? { policy: null, errors } : {
    policy: { assignOrder: order as WorkerBilling[], familyOrder, neverOffer, holderIdleMin: idle as number, releaseGoneHolder: stale.release_gone_holder as boolean, goneGraceMin: grace as number, spawnBrains , assignable },
    errors,
  };
}

/** The live door policy · null when unreadable (callers keep their pre-door behaviour, never a guess). */
export function loadAssignPolicy(path = workerProfilePolicyPath()): AssignPolicy | null {
  try { return existsSync(path) ? parseAssignPolicy(readFileSync(path, 'utf8')).policy : null; } catch { return null; }
}

const up = (s: string): string => s.trim().toUpperCase();
const rankIn = (list: readonly string[], v: string | undefined): number => { const i = v === undefined ? -1 : list.indexOf(v); return i < 0 ? list.length : i; };

/**
 * The one worker order: billing (assign_order) → family (family_order) → the caller's order (the census gives idle longest
 * first). Stable — two workers of one billing ⊕ family keep the census order.
 */
export function orderWorkers<T extends Pick<WorkerProfile, 'brain'>>(workers: readonly T[], policy: Pick<AssignPolicy, 'assignOrder' | 'familyOrder'>): T[] {
  return workers.map((w, i) => ({ w, i })).sort((x, y) =>
    rankIn(policy.assignOrder, x.w.brain?.billing ?? 'metered') - rankIn(policy.assignOrder, y.w.brain?.billing ?? 'metered')
    || rankIn(policy.familyOrder, x.w.brain?.family) - rankIn(policy.familyOrder, y.w.brain?.family)
    || x.i - y.i).map(({ w }) => w);
}

/** A cell as the door reads it (structural — a board cell · a DSP cell · a fleet cellId). */
export interface OfferCell { readonly id: string; readonly version: string; readonly dispatchKind?: string }

export type OfferRefusal =
  | { readonly ok: false; readonly why: 'never-offer'; readonly detail: string }
  | { readonly ok: false; readonly why: 'lease-held'; readonly holder: string; readonly detail: string };

/** May `asker` be offered `cell`? Never an umbrella/decision cell · never a cell another seat holds a live lease on. */
export function offerable(cell: OfferCell, input: { readonly rows: readonly CellWriterLease[]; readonly nowMs: number; readonly silenceMin: number;
  readonly policy: Pick<AssignPolicy, 'neverOffer'>; readonly asker?: string }): { readonly ok: true } | OfferRefusal {
  if (cell.dispatchKind && input.policy.neverOffer.includes(cell.dispatchKind)) {
    return { ok: false, why: 'never-offer', detail: `${cell.id} is a ${cell.dispatchKind} cell — never offered to a worker (worker-fleet.yaml assign.never_offer)` };
  }
  const held = activeLease(input.rows, cell.version, cell.id, input.nowMs, input.silenceMin);
  if (held && (!input.asker || up(held.seat) !== up(input.asker))) {
    return { ok: false, why: 'lease-held', holder: held.seat, detail: `${cell.id} is held by ${held.seat}${held.assignment ? ` (${held.assignment.door} · ${held.assignment.brain ?? 'brain ?'})` : ''} since ${held.startedAt}` };
  }
  return { ok: true };
}

/** What the door reads of the census (src/worker/census.ts WorkerCensus, structural). */
export interface CensusView {
  readonly profiles: readonly WorkerProfile[];
  readonly assignable: readonly WorkerProfile[];
  readonly sourceErrors: readonly string[];
}

export interface FleetBatchLiveness {
  /** Local short hostname, matching the fleet-batch claim seat. */
  readonly host: string;
  /** True only when the local OS confirms that this PID no longer exists. */
  readonly isGone: (pid: number) => boolean;
}

export function localFleetBatchLiveness(): FleetBatchLiveness {
  return {
    host: hostname().split('.')[0]!,
    isGone(pid) {
      try {
        process.kill(pid, 0);
        return false;
      } catch (error) {
        return (error as NodeJS.ErrnoException).code === 'ESRCH';
      }
    },
  };
}

function isFleetBatchGone(seat: string, batch?: FleetBatchLiveness): boolean {
  const batchSeat = /^FLEET-BATCH@([^#]+)#([0-9]+)$/.exec(up(seat));
  if (!batchSeat || !batch || batchSeat[1] !== up(batch.host)) return false;
  const pid = Number(batchSeat[2]);
  return pid > 0 && pid <= 0x7fff_ffff && batch.isGone(pid);
}

export interface StaleLease { readonly lease: CellWriterLease; readonly why: 'holder-gone' | 'holder-idle' | 'lease-expired' }

/**
 * Live leases whose holder no longer works the cell:
 *  · fleet-batch — the local OS confirms the claim-seat PID is gone. This also covers legacy
 *    rows without assignment metadata, and works independently of census availability.
 *  · holder-gone (other seats) — the census knows the holder as ended (no pane · done · failed), or a door-written row (it names a worker)
 *    whose worker the census does not list at all · only when every census source answered and release_gone_holder is on.
 *    A row without `assignment` whose seat the census does not know (a coordinator's own claim) is never «gone» · a lease
 *    younger than gone_grace_min is never «gone» (a just-opened worker the census does not list yet).
 *  · holder-idle — the holder is a live worker, idle, on no cell, and the lease saw no start/receipt for holder_idle_min.
 */
export function staleLeases(rows: readonly CellWriterLease[], census: CensusView | null, nowMs: number, policy: Pick<AssignPolicy, 'holderIdleMin' | 'releaseGoneHolder' | 'goneGraceMin'>, batch?: FleetBatchLiveness): StaleLease[] {
  const byId = new Map(census?.profiles.map((p) => [up(p.id), p] as const));
  const censusWhole = census?.sourceErrors.length === 0;
  const out: StaleLease[] = [];
  for (const lease of foldLeases(rows).values()) {
    if (lease.endedAt) continue;
    if (isFleetBatchGone(lease.seat, batch)) {
      if (policy.releaseGoneHolder) out.push({ lease, why: 'holder-gone' });
      continue;
    }
    if (/^FLEET-BATCH@([^#]+)#([0-9]+)$/.test(up(lease.seat))) continue;
    const p = byId.get(up(lease.assignment?.worker ?? lease.seat)) ?? byId.get(up(lease.seat));
    const basis = Date.parse(lease.lastReceiptAt ?? lease.startedAt);
    const goneOk = policy.releaseGoneHolder && censusWhole && Number.isFinite(basis) && nowMs - basis > policy.goneGraceMin * MIN;
    if (!p) {
      if (lease.assignment && goneOk) out.push({ lease, why: 'holder-gone' });
      continue;
    }
    if (p.state === 'no-pane' || p.state === 'done' || p.state === 'failed') {
      if (goneOk) out.push({ lease, why: 'holder-gone' });
      continue;
    }
    if (p.state === 'idle' && p.cell === null && Number.isFinite(basis) && nowMs - basis > policy.holderIdleMin * MIN) out.push({ lease, why: 'holder-idle' });
  }
  return out;
}

/** Close the stale leases (the same release verb the seat uses) — returns the closed rows. */
export function releaseStale(store: LeaseStore, census: CensusView | null, nowMs: number, policy: AssignPolicy, batch = localFleetBatchLiveness()): StaleLease[] {
  const stale = staleLeases(store.read(), census, nowMs, policy, batch);
  const closed: StaleLease[] = [];
  for (const s of stale) {
    const row = releaseLease(store, { version: s.lease.version, cell: s.lease.cell, seat: s.lease.seat, nowMs });
    if (row) closed.push({ lease: row, why: s.why });
  }
  return closed;
}

/** The brain a door opens when no idle worker fits: first family in family_order with a spawn brain (and allowed). */
export function spawnBrain(policy: Pick<AssignPolicy, 'spawnBrains'>, families?: readonly string[]): SpawnBrain | null {
  return policy.spawnBrains.find((b) => !families?.length || families.includes(b.family)) ?? null;
}

/** Workers holding a live lease right now (a worker works one cell — never offered a second). */
/** WORKER-ASSIGNABLE-ALL-BODIES — busy workers counted per body (the ids the census knows). */
function activeBodies(busy: ReadonlySet<string>, profiles: readonly Pick<WorkerProfile, 'id' | 'body'>[]): Map<WorkerBody, number> {
  const out = new Map<WorkerBody, number>();
  for (const p of profiles) if (busy.has(up(p.id))) out.set(p.body, (out.get(p.body) ?? 0) + 1);
  return out;
}

/** The per-body door rule (fit kinds ⊕ max_active) · absent rules = every census-assignable worker fits, as before. */
function takes(policy: Pick<AssignPolicy, 'assignable'>, w: WorkerProfile, cell: OfferCell, active: ReadonlyMap<WorkerBody, number>): boolean {
  return !policy.assignable?.length || bodyTakes(w, cell.dispatchKind, active, { assignable: policy.assignable });
}

function busyWorkers(rows: readonly CellWriterLease[], nowMs: number, silenceMin: number): Set<string> {
  const busy = new Set<string>();
  for (const l of foldLeases(rows).values()) {
    if (activeLease([l], l.version, l.cell, nowMs, silenceMin)) busy.add(up(l.assignment?.worker ?? l.seat));
  }
  return busy;
}

export interface PlannedPair { readonly worker: WorkerProfile; readonly cell: OfferCell }

/**
 * Pure batch pick (a supervisor tick · the sim): every idle worker in door order takes the next offerable cell in the
 * caller's rank, distinct cells, one cell per worker, busy workers skipped. Cells refused are named once with why.
 */
export function planAssignments(input: { readonly workers: readonly WorkerProfile[]; readonly cells: readonly OfferCell[];
  readonly rows: readonly CellWriterLease[]; readonly nowMs: number; readonly silenceMin: number; readonly policy: AssignPolicy;
  /** every live worker the census knows (busy ones included) — the per-body max_active count · absent = `workers`. */
  readonly profiles?: readonly WorkerProfile[] }): {
  readonly pairs: PlannedPair[]; readonly refused: { readonly cell: string; readonly why: string; readonly holder?: string }[] } {
  const busy = busyWorkers(input.rows, input.nowMs, input.silenceMin);
  const refused: { cell: string; why: string; holder?: string }[] = [];
  const open: OfferCell[] = [];
  for (const c of input.cells) {
    const o = offerable(c, { rows: input.rows, nowMs: input.nowMs, silenceMin: input.silenceMin, policy: input.policy });
    if (o.ok) open.push(c); else refused.push({ cell: c.id, why: o.why, ...(o.why === 'lease-held' ? { holder: o.holder } : {}) });
  }
  const pairs: PlannedPair[] = [];
  const active = activeBodies(busy, input.profiles ?? input.workers);
  const left = [...open];
  for (const worker of orderWorkers(input.workers.filter((w) => !busy.has(up(w.id))), input.policy)) {
    if (left.length === 0) break;
    const at = left.findIndex((cell) => takes(input.policy, worker, cell, active));
    if (at < 0) continue;
    const [cell] = left.splice(at, 1);
    pairs.push({ worker, cell: cell! });
    active.set(worker.body, (active.get(worker.body) ?? 0) + 1);
  }
  return { pairs, refused };
}

/** «Who is doing what» — every live lease, door-written rows first naming worker ⊕ brain ⊕ host ⊕ door. */
export function assignmentsNow(rows: readonly CellWriterLease[], nowMs: number, silenceMin: number): CellWriterLease[] {
  return [...foldLeases(rows).values()].filter((l) => activeLease([l], l.version, l.cell, nowMs, silenceMin) !== undefined)
    .sort((a, b) => Number(!a.assignment) - Number(!b.assignment) || a.startedAt.localeCompare(b.startedAt) || a.cell.localeCompare(b.cell));
}

export interface ClaimInput {
  readonly cell: OfferCell;
  /** The lease seat — the worker itself (pull · wake) or the spawning owner (fleet · mission). */
  readonly seat: string;
  readonly assignment?: LeaseAssignment;
  readonly worktree?: string;
  readonly head?: string;
}

/**
 * The sync door (pull: the caller is the worker): offer rule ⊕ lease with the assignment row. A lost race (another seat took
 * the lease between read and write) comes back as lease-held — the caller moves on, nothing half-written.
 */
export function claimCell(store: LeaseStore, input: ClaimInput, ctx: { readonly nowMs: number; readonly silenceMin: number; readonly policy: Pick<AssignPolicy, 'neverOffer'> }):
  { readonly ok: true; readonly lease: CellWriterLease } | OfferRefusal {
  const o = offerable(input.cell, { rows: store.read(), nowMs: ctx.nowMs, silenceMin: ctx.silenceMin, policy: ctx.policy, asker: input.seat });
  if (!o.ok) return o;
  const got = acquireLease(store, { version: input.cell.version, cell: input.cell.id, seat: input.seat, worktree: input.worktree ?? '', head: input.head ?? 'unknown',
    nowMs: ctx.nowMs, assignment: input.assignment }, ctx.silenceMin);
  return got.ok ? { ok: true, lease: got.lease }
    : { ok: false, why: 'lease-held', holder: got.holder.seat, detail: `${input.cell.id} is held by ${got.holder.seat} since ${got.holder.startedAt}` };
}

/** A goal with no board cell still takes one lease row (version `goal`) — the ledger answers for it too. */
export const goalCell = (key: string): OfferCell => ({ id: `goal:${key.trim()}`, version: 'goal' });

export type AssignTarget = { readonly cell: OfferCell } | { readonly goal: string; readonly key: string };

export interface BackendOk { readonly ok: true; readonly model?: string; readonly worker: string; readonly host?: string | null; readonly detail?: string }
export type BackendAnswer = BackendOk | { readonly ok: false; readonly detail: string };

export interface AssignBackends {
  /** Hand the target to an idle worker (hand tab: wake/pull · ACP harness child: send). */
  readonly wake?: (worker: WorkerProfile, target: AssignTarget) => Promise<BackendAnswer> | BackendAnswer;
  /** Open a new fleet worker on this brain (params.model = brain.model). */
  readonly fleet?: (brain: SpawnBrain, target: AssignTarget) => Promise<BackendAnswer> | BackendAnswer;
  /** Open an agent mission on this brain's backend. */
  readonly mission?: (brain: SpawnBrain, target: AssignTarget) => Promise<BackendAnswer> | BackendAnswer;
}

export interface AssignRequest {
  readonly target: AssignTarget;
  /** The door the caller is (lands on the lease row). */
  readonly door: AssignDoor;
  /** auto = an idle worker first, else a spawn (fleet before mission) · wake/fleet/mission = that backend only. */
  readonly via?: 'auto' | AssignBackend;
  /** Allowed brain families (absent = any). */
  readonly families?: readonly string[];
  readonly host?: string;
  /** Who spawns (the lease seat for fleet/mission). */
  readonly owner: string;
}

export interface AssignDeps {
  readonly policy: AssignPolicy;
  readonly leases: LeaseStore;
  readonly silenceMin: number;
  readonly census: () => Promise<CensusView | null> | CensusView | null;
  readonly backends: AssignBackends;
  readonly now: () => number;
  /** FLEET-GOAL-AUTO-DECOMPOSE — a goal target walks graphs/work/goal-decompose.yaml before any lease or backend: `launch: false`
   *  = the graph handled it (split into sub-cells · decision card · blocked) and the door spawns nothing for it. */
  readonly decompose?: (target: { readonly goal: string; readonly key: string }) => Promise<{ readonly launch: true } | { readonly launch: false; readonly detail: string }>;
}

export type AssignResult =
  | { readonly ok: true; readonly backend: AssignBackend; readonly worker: string; readonly brain: string | null; readonly host: string | null; readonly cell: string; readonly released: readonly StaleLease[]; readonly detail: string }
  | { readonly ok: false; readonly why: 'never-offer' | 'lease-held' | 'no-worker' | 'backend-failed' | 'decomposed'; readonly holder?: string; readonly released: readonly StaleLease[]; readonly detail: string };

const cellOf = (t: AssignTarget): OfferCell => ('cell' in t ? t.cell : goalCell(t.key));

/**
 * THE door. 1 stale leases closed (census) · 2 offer rule (never-offer · lease-held) · 3 pick: an idle census worker in door
 * order (not busy · family/host constraints) → wake, else the first spawn brain → fleet (else mission) · 4 lease row with
 * the assignment · 5 backend · a failed backend releases its lease.
 */
export async function assignWork(req: AssignRequest, deps: AssignDeps): Promise<AssignResult> {
  const nowMs = deps.now();
  let census: CensusView | null = null;
  try { census = await deps.census(); } catch { census = null; }
  const released = releaseStale(deps.leases, census, nowMs, deps.policy);
  const cell = cellOf(req.target);
  const pre = offerable(cell, { rows: deps.leases.read(), nowMs, silenceMin: deps.silenceMin, policy: deps.policy });
  if (!pre.ok) return { ...pre, released };
  // A partial census cannot prove absence. The writer's own silence deadline still applies.
  const expired = reclaimSilentWriter(deps.leases, cell.version, cell.id, nowMs, deps.silenceMin);
  if (expired) released.push({ lease: expired, why: 'lease-expired' });
  if ('goal' in req.target && deps.decompose) {
    let d: { readonly launch: true } | { readonly launch: false; readonly detail: string };
    try { d = await deps.decompose(req.target); } catch (error) { d = { launch: false, detail: `decompose threw: ${error instanceof Error ? error.message : String(error)}` }; }
    if (!d.launch) return { ok: false, why: 'decomposed', released, detail: d.detail };
  }
  const via = req.via ?? 'auto';
  const fits = (w: WorkerProfile): boolean => (!req.families?.length || req.families.includes(w.brain?.family ?? ''))
    && (!req.host || (w.host ?? 'local') === req.host);
  const ctx = { nowMs, silenceMin: deps.silenceMin, policy: deps.policy };

  if ((via === 'auto' || via === 'wake') && deps.backends.wake && census) {
    const busy = busyWorkers(deps.leases.read(), nowMs, deps.silenceMin);
    const active = activeBodies(busy, census.profiles);
    for (const w of orderWorkers(census.assignable.filter((x) => fits(x) && !busy.has(up(x.id)) && takes(deps.policy, x, cell, active)), deps.policy)) {
      const assignment: LeaseAssignment = { worker: w.id, brain: w.brain?.model ?? null, host: w.host, door: req.door };
      const got = claimCell(deps.leases, { cell, seat: w.id, assignment }, ctx);
      if (!got.ok) return { ...got, released };
      const answer = await safeCall(() => deps.backends.wake!(w, req.target));
      if (!answer.ok) { releaseLease(deps.leases, { version: cell.version, cell: cell.id, seat: w.id, nowMs }); continue; }
      return { ok: true, backend: 'wake', worker: w.id, brain: w.brain?.model ?? null, host: w.host, cell: cell.id, released, detail: answer.detail ?? `wake ${w.id}` };
    }
    if (via === 'wake') return { ok: false, why: 'no-worker', released, detail: `no idle worker fits ${cell.id}${req.families?.length ? ` (families ${req.families.join('|')})` : ''}` };
  }

  const brain = spawnBrain(deps.policy, req.families);
  const backend: AssignBackend | null = via === 'fleet' || via === 'mission' ? via
    : deps.backends.fleet ? 'fleet' : deps.backends.mission ? 'mission' : null;
  const run = backend === 'fleet' ? deps.backends.fleet : backend === 'mission' ? deps.backends.mission : undefined;
  if (!brain || !backend || !run) return { ok: false, why: 'no-worker', released, detail: `no idle worker and no spawn door for ${cell.id}` };
  const pending: LeaseAssignment = { worker: `${backend}:pending`, brain: brain.model, host: req.host ?? null, door: req.door };
  const got = claimCell(deps.leases, { cell, seat: req.owner, assignment: pending }, ctx);
  if (!got.ok) return { ...got, released };
  const answer = await safeCall(() => run(brain, req.target));
  if (!answer.ok) {
    releaseLease(deps.leases, { version: cell.version, cell: cell.id, seat: req.owner, nowMs });
    return { ok: false, why: 'backend-failed', released, detail: `${backend} ${brain.family}: ${answer.detail}` };
  }
  // the same seat renews the row with the spawned worker's id (one row per cell · the latest wins).
  acquireLease(deps.leases, { version: cell.version, cell: cell.id, seat: req.owner, worktree: '', head: 'unknown', nowMs,
    assignment: { ...pending, brain: answer.model ?? pending.brain, worker: answer.worker, host: answer.host ?? pending.host } }, deps.silenceMin);
  return { ok: true, backend, worker: answer.worker, brain: answer.model ?? brain.model, host: answer.host ?? pending.host, cell: cell.id, released, detail: answer.detail ?? `${backend} ${brain.family}` };
}

async function safeCall(f: () => Promise<BackendAnswer> | BackendAnswer): Promise<BackendAnswer> {
  try { return await f(); } catch (error) { return { ok: false, detail: error instanceof Error ? error.message : String(error) }; }
}

export interface DoorParts { readonly policy: AssignPolicy; readonly store: LeaseStore; readonly silenceMin: number; readonly now: () => number }

/** The fleet's hooks on this door (src/worker/fleet.ts FleetDoor, structural): brain · claim · bind · release. */
export function fleetDoor(parts: DoorParts): {
  brain(request: { readonly params?: Readonly<Record<string, unknown>> }): string | null;
  claim(request: { readonly cellId?: string; readonly owner: string; readonly params?: Readonly<Record<string, unknown>>; readonly coordinated?: boolean }, model: string | null): { readonly ok: true } | { readonly ok: false; readonly detail: string };
  bind(request: { readonly cellId?: string; readonly owner: string; readonly params?: Readonly<Record<string, unknown>> }, registryId: string, model: string | null): void;
  renew(request: { readonly cellId?: string; readonly owner: string; readonly params?: Readonly<Record<string, unknown>> }): boolean;
  release(request: { readonly cellId?: string; readonly owner: string; readonly params?: Readonly<Record<string, unknown>> }): void;
} {
  const families = (p?: Readonly<Record<string, unknown>>): string[] | undefined => (Array.isArray(p?.families) ? strList(p!.families) : undefined);
  const cellFor = (r: { readonly cellId?: string; readonly params?: Readonly<Record<string, unknown>> }): OfferCell => ({
    id: r.cellId!, version: typeof r.params?.version === 'string' ? r.params.version : 'fleet',
    ...(typeof r.params?.dispatchKind === 'string' ? { dispatchKind: r.params.dispatchKind } : {}),
  });
  const host = (r: { readonly params?: Readonly<Record<string, unknown>> }): string | null => (typeof r.params?.host === 'string' ? r.params.host : null);
  return {
    brain: (r) => spawnBrain(parts.policy, families(r.params))?.model ?? null,
    claim: (r, model) => {
      const got = claimCell(parts.store, { cell: cellFor(r), seat: r.owner, assignment: r.coordinated ? undefined : { worker: 'fleet:pending', brain: model, host: host(r), door: 'fleet-spawn' } },
        { nowMs: parts.now(), silenceMin: parts.silenceMin, policy: parts.policy });
      return got.ok ? { ok: true } : { ok: false, detail: got.detail };
    },
    bind: (r, registryId, model) => {
      const c = cellFor(r);
      acquireLease(parts.store, { version: c.version, cell: c.id, seat: r.owner, worktree: '', head: 'unknown', nowMs: parts.now(),
        assignment: { worker: registryId, brain: model, host: host(r), door: 'fleet-spawn' } }, parts.silenceMin);
    },
    renew: (r) => {
      const c = cellFor(r);
      return recordLeaseReceipt(parts.store, { version: c.version, cell: c.id, seat: r.owner,
        nowMs: parts.now(), receipt: 'Remote batch heartbeat' }) !== undefined;
    },
    release: (r) => { const c = cellFor(r); releaseLease(parts.store, { version: c.version, cell: c.id, seat: r.owner, nowMs: parts.now() }); },
  };
}

/** `eln agent mission` typed by a person on this door: the goal's lease row (worker `mission-<branch>` · the backend it
 *  resolved). The backend stays the person's (--backend) or the mission resolver's default (user-configured provider ·
 *  exhaustion chain) — a mission the DOOR opens (assignWork via mission) takes spawnBrain's backend instead. */
export function missionDoor(parts: DoorParts): {
  note(input: { readonly branch: string; readonly backend: string; readonly owner: string; readonly host: string | null }): void;
} {
  return {
    note: (input) => {
      const brain = parts.policy.spawnBrains.find((b) => b.missionBackend === input.backend);
      claimCell(parts.store, { cell: goalCell(`mission:${input.branch}`), seat: input.owner,
        assignment: { worker: `mission-${input.branch}`, brain: brain?.model ?? input.backend, host: input.host, door: 'mission' } },
      { nowMs: parts.now(), silenceMin: parts.silenceMin, policy: parts.policy });
    },
  };
}

export interface RepairCellClaim {
  readonly pr: number;
  readonly cell: string;
  readonly seat: string;
  readonly startedAt: string;
  readonly version: string;
}

export interface RepairClaimReadResult {
  readonly claims: ReadonlyMap<number, RepairCellClaim>;
  /** Present only for a complete ledger read. Missing data cannot establish author inactivity. */
  readonly activeSeats?: ReadonlySet<string>;
  readonly error?: string;
}

const REPAIR_CELL_RE = /^LAND-REPAIR-(\d+)$/i;

function isLeaseRow(value: unknown): value is CellWriterLease {
  if (!value || typeof value !== 'object') return false;
  const r = value as Record<string, unknown>;
  return typeof r.cell === 'string' && typeof r.version === 'string' && typeof r.seat === 'string'
    && typeof r.startedAt === 'string'
    && (r.endedAt === null || typeof r.endedAt === 'string')
    && (r.lastReceiptAt === null || typeof r.lastReceiptAt === 'string');
}

/**
 * Pure reader over nexus cell-writer lease rows: returns currently active `LAND-REPAIR-<PR>` claims,
 * skipping ended, silence-expired, or confirmed-dead local `fleet-batch@host#pid` leases.
 */
export function activeRepairCellClaims(
  rows: readonly CellWriterLease[],
  nowMs: number,
  silenceMin: number,
  batch: FleetBatchLiveness = localFleetBatchLiveness(),
): ReadonlyMap<number, RepairCellClaim> {
  const out = new Map<number, RepairCellClaim>();
  for (const row of foldLeases(rows).values()) {
    const match = REPAIR_CELL_RE.exec(row.cell.trim());
    if (!match) continue;
    const pr = Number(match[1]);
    if (!Number.isSafeInteger(pr) || pr <= 0) continue;
    if (!activeLease([row], row.version, row.cell, nowMs, silenceMin)) continue;
    if (isFleetBatchGone(row.seat, batch)) continue;
    const prev = out.get(pr);
    if (!prev || row.startedAt > prev.startedAt) {
      out.set(pr, { pr, cell: row.cell.trim().toUpperCase(), seat: up(row.seat), startedAt: row.startedAt, version: row.version });
    }
  }
  return out;
}

const RUNS_FRESH_MS = 30 * 60_000; // not-policy: twice the age at which the run page itself is marked late
/** The steps of a run whose body is out or whose answer is on its way (run-table RunRow.step). Every other word, a finished run's too, holds nobody. */
const AT_WORK = new Set(['starting', 'working', 'shipping', 'answered, HQ has not taken it']);
/** The PRs a fleet repair is at work on now, from the conductor's run table: the lease ledger holds the hands' claims only. The table's
 *  `runs` are the placed batches only (run-table conductorPart; what ended goes to `ended`), so a table the conductor stopped writing names nobody, like an
 *  unreadable one — the plain push of the repair still refuses the second of two. */
export function fleetRepairs(stateRoot: string | undefined, nowMs: number): Map<number, Pick<RepairCellClaim, 'seat'>> {
  const out = new Map<number, Pick<RepairCellClaim, 'seat'>>();
  if (stateRoot === undefined) return out;
  try {
    const { join } = require('node:path') as typeof import('node:path');
    const t = JSON.parse(readFileSync(join(stateRoot, 'loop-agents', 'fleet-conductor', 'runs.json'), 'utf8')) as { at?: string; runs?: { goal?: string; batch?: string | null; step?: string }[] };
    if (!(Math.abs(nowMs - Date.parse(t.at ?? '')) < RUNS_FRESH_MS)) return out;
    for (const r of t.runs ?? []) {
      if (!AT_WORK.has(r.step ?? '')) continue;
      const pr = Number(/^LAND-REPAIR-(\d+)(?:-|$)/iu.exec(r.goal ?? '')?.[1] ?? 0);
      if (pr) out.set(pr, { seat: `fleet:${r.batch ?? '?'}` });
    }
  } catch { /* absent on a host without a conductor */ }
  return out;
}

const CLASH_FRESH_MS = 60 * 60_000; // not-policy: a check server's longest solve and one more start; an older row is a line that stopped
/** CLASH-LINE-IS-SEEN: the PRs whose clash a check server is solving now, from the clash line's own record. The other way round from `fleetRepairs`: the line
 *  leaves a PR to a fleet repair at work, and a repair starts on none that the line has out. Both push to the same branch, and the second push is lost. */
export function clashesUnderWay(stateRoot: string | undefined, nowMs: number): ReadonlySet<number> {
  const out = new Set<number>();
  if (stateRoot === undefined) return out;
  try {
    const { join } = require('node:path') as typeof import('node:path');
    const fd = openSync(join(stateRoot, 'land-graph', 'head-moves.jsonl'), 'r');
    try {
      let pos = fstatSync(fd).size, suffix = '', done = false;
      const lines: string[] = [];
      // source: 내부 문서 `SIMKIT` — bounded reads from the end of the ledger.
      const buffer = Buffer.alloc(64 * 1024);
      while (pos > 0 && !done) {
        const size = Math.min(pos, buffer.length); pos -= size;
        const count = readSync(fd, buffer, 0, size, pos);
        if (count !== size) throw new Error('short head-move ledger read');
        const parts = (buffer.toString('utf8', 0, count) + suffix).split('\n');
        suffix = parts.shift() ?? '';
        for (let i = parts.length - 1; i >= 0; i--) {
          const line = parts[i]!;
          if (!line) continue;
          let row: { at?: number };
          try { row = JSON.parse(line); } catch { continue; }
          if (typeof row.at === 'number' && nowMs - row.at >= CLASH_FRESH_MS) { done = true; break; }
          lines.push(line);
        }
      }
      if (!done && pos === 0 && suffix) lines.push(suffix);
      for (const line of lines.reverse()) {
        let r: { at?: number; pr?: number; event?: string };
        try { r = JSON.parse(line); } catch { continue; }
        if (!r.pr) continue;
        if ((r.event === 'submitted' || r.event === 'attempt') && nowMs - (r.at ?? 0) < CLASH_FRESH_MS) out.add(r.pr); else out.delete(r.pr);
      }
    } finally { closeSync(fd); }
  } catch { /* absent on a host that lands nothing */ }
  return out;
}

/**
 * Fail-open reader for live repair lane / land-train callers: reads `<stateRoot>/nexus/cell-writer-leases.jsonl`,
 * returning active `LAND-REPAIR-<PR>` claims. If the ledger is missing, unreadable, or corrupt, logs one
 * observation line and returns an empty/fail-open result without throwing.
 */
export function readRepairCellClaims(opts?: {
  readonly stateRoot?: string;
  readonly leasePath?: string;
  readonly nowMs?: number;
  readonly silenceMin?: number;
  readonly batch?: FleetBatchLiveness;
  readonly warn?: (line: string) => void;
}): RepairClaimReadResult {
  const { join } = require('node:path') as typeof import('node:path');
  const noteIssue = (line: string): void => {
    try { (require('../debug/log.js') as typeof import('../debug/log.js')).debug.log('repair-lane', 'repair-lane.claim-ledger-unreadable', { line }); } catch { /* observation is fail-open */ }
    try { opts?.warn?.(line); } catch { /* fail-open */ }
  };
  let leasePath = opts?.leasePath;
  if (!leasePath) {
    try {
      const root = opts?.stateRoot ?? (require('../instance/resolve.js') as typeof import('../instance/resolve.js')).effectiveInstanceRoot();
      leasePath = join(root, 'nexus', 'cell-writer-leases.jsonl');
    } catch (error) {
      const line = `claim ledger path unresolved (fail-open): ${error instanceof Error ? error.message : String(error)}`;
      noteIssue(line);
      return { claims: new Map(), error: line };
    }
  }
  let silenceMin = opts?.silenceMin;
  if (silenceMin === undefined) {
    try {
      silenceMin = (require('../nexus/cell-writer-lease.js') as typeof import('../nexus/cell-writer-lease.js')).writerLeaseSilenceMin();
    } catch (error) {
      const line = `writer lease policy unreadable (fail-open): ${error instanceof Error ? error.message : String(error)}`;
      noteIssue(line);
      return { claims: new Map(), error: line };
    }
  }
  if (!existsSync(leasePath)) {
    const line = `claim ledger missing (fail-open): ${leasePath}`;
    noteIssue(line);
    return { claims: new Map(), error: line };
  }
  let raw: string;
  try {
    raw = readFileSync(leasePath, 'utf8');
  } catch (error) {
    const line = `claim ledger unreadable (fail-open): ${leasePath} (${error instanceof Error ? error.message : String(error)})`;
    noteIssue(line);
    return { claims: new Map(), error: line };
  }
  const rows: CellWriterLease[] = [];
  let badLines = 0;
  for (const chunk of raw.split('\n')) {
    const trimmed = chunk.trim();
    if (!trimmed) continue;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (isLeaseRow(parsed)) rows.push(parsed);
      else badLines++;
    } catch {
      badLines++;
    }
  }
  const nowMs = opts?.nowMs ?? Date.now();
  const claims = activeRepairCellClaims(rows, nowMs, silenceMin, opts?.batch);
  if (badLines > 0) {
    const line = `claim ledger corrupt rows (${badLines} skipped, fail-open): ${leasePath}`;
    noteIssue(line);
    return { claims, error: line };
  }
  return { claims, activeSeats: activeWipSeats(rows, nowMs, silenceMin) };
}

/** Live wiring of the door's shared parts: the nexus lease ledger ⊕ the silence window ⊕ the policy. */
export function liveAssignParts(): { readonly policy: AssignPolicy | null; readonly store: LeaseStore; readonly silenceMin: number } {
  const { effectiveInstanceRoot } = require('../instance/resolve.js') as typeof import('../instance/resolve.js');
  const { fileLeaseStore, writerLeaseSilenceMin } = require('../nexus/cell-writer-lease.js') as typeof import('../nexus/cell-writer-lease.js');
  const { join } = require('node:path') as typeof import('node:path');
  return { policy: loadAssignPolicy(), store: fileLeaseStore(join(effectiveInstanceRoot(), 'nexus', 'cell-writer-leases.jsonl')), silenceMin: writerLeaseSilenceMin() };
}
