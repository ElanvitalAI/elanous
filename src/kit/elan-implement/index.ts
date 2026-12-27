// kit/elan-implement — ELAN-IMPLEMENTS-VIA-BODY (CEO 12-19 21:5x «엘란도 하나의 구현체 — 엘란이 있고 그 몸이 손·함대·캡슐»).
// S: an Elan (DSP · guardian · TC …) observes, judges and mails. The 12-19 map (seat-state/OP/plans/ELAN-AS-IMPLEMENTER-MAP-1219.md)
//    found no live chain «Elan → lease a body → run → supervise → harvest»: the land-repair organ started task Elans that sat 60 min
//    and were cut «idle 60m» (142 of 151 generations done 0) · a hand given a cell with no commit is never moved to another body.
// C: an «implement / repair» prescription ends as a cell or a mail — nobody carries it, nobody notices a body that stopped after one
//    turn with no commit, nobody counts what an Elan finished.
// Q: one pure tick — which task gets which body (a tab's main thread · a harness child · a subagent and its brain), when is a body
//    stalled, which body is leased next, what is harvested?
// A: `elanImplementTick` (no IO). Tasks = adoptable cells (owner · claim · writer empty for unpulled_min). Someone else taking the cell
//    wins (yield). A body that ended its turn with no new commit for stall_ticks is re-leased; an actively working body is not cut
//    merely for lacking commits. The next body comes from the prescription kind's tiers (graphs/policies/elan-implement.yaml order)
//    — inside a tier the best recent success rate · a subagent's brain = the best live pace weight among the brains it has not tried.
//    Nothing left / max_leases_per_task = give up (the cell goes back to the board). A body that ended with ≥1 new commit (or reached
//    the wall with ≥1) = harvest (PR · head · commits · body) into the Elan's ledger.
// 세 얼굴: 관측 = the Elan's implement ledger rows (lease · relet · yield · harvest · giveup) / 판단 근거 = elan-implement.yaml ⊕ the
//   board ⊕ the PR head ⊕ the body's own status ⊕ the pace weights / 수복과 인계 = relet to another body · give up → back to hands.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';

export type PrescriptionKind = 'implement' | 'repair' | 'review' | 'supervise';
export type BodyDoor = 'main-thread' | 'harness-child' | 'subagent';
export interface BodyDecl { readonly id: string; readonly door: BodyDoor; readonly lineage: string; readonly kinds: readonly PrescriptionKind[]; readonly stallMin: number }
export interface RxRoutingPolicy {
  readonly kinds: readonly PrescriptionKind[];
  readonly repairDoors: readonly string[];
  readonly implementDoors: readonly string[];
}
export interface ElanImplementPolicy {
  readonly actors: readonly string[]; readonly cellPrefix: string; readonly unpulledMin: number; readonly perTickMax: number;
  readonly activeMax: number; readonly maxLeasesPerTask: number; readonly maxFailuresPerBody: number; readonly stallTicks: number; readonly leaseWallMin: number;
  readonly successWindowH: number; readonly successPrior: number;
  readonly bodies: readonly BodyDecl[]; readonly brainDoors: readonly string[];
  readonly order: Readonly<Record<PrescriptionKind, readonly (readonly string[])[]>>;
  readonly rx: RxRoutingPolicy;
}
export const ELAN_IMPLEMENT_POLICY = resolve(import.meta.dir, '../../../graphs/policies/elan-implement.yaml');
const KINDS: readonly PrescriptionKind[] = ['implement', 'repair', 'review', 'supervise'];
const DOORS: readonly BodyDoor[] = ['main-thread', 'harness-child', 'subagent'];
const NAME = /^[a-z][a-z0-9-]*$/u;

export function parseElanImplementPolicy(text: string): ElanImplementPolicy {
  const y = (parse(text) ?? {}) as Record<string, unknown>;
  const bad = (k: string): never => { throw new Error(`elan-implement.yaml ${k}`); };
  const int = (k: string, min = 1): number => { const v = y[k]; return typeof v === 'number' && Number.isInteger(v) && v >= min ? v : bad(k); };
  const names = (v: unknown, k: string): string[] => (Array.isArray(v) && v.length && v.every(x => typeof x === 'string' && NAME.test(x)) ? v as string[] : bad(k));
  if (y.schema !== 'elan-implement/1') bad('schema');
  const actors = Array.isArray(y.actors) && y.actors.length && y.actors.every(a => typeof a === 'string' && a.trim()) ? y.actors.map(a => String(a).trim().toUpperCase()) : bad('actors');
  const cellPrefix = typeof y.cell_prefix === 'string' && /^[A-Z][A-Z0-9-]{1,30}-$/u.test(y.cell_prefix) ? y.cell_prefix : bad('cell_prefix');
  if (!Array.isArray(y.bodies) || !y.bodies.length) bad('bodies');
  const ids = new Set<string>();
  const bodies = (y.bodies as unknown[]).map((raw, i): BodyDecl => {
    const b = (raw ?? {}) as Record<string, unknown>;
    const id = typeof b.id === 'string' && NAME.test(b.id) && !ids.has(b.id) ? b.id : bad(`bodies[${i}].id`);
    ids.add(id);
    const door = DOORS.includes(b.door as BodyDoor) ? b.door as BodyDoor : bad(`bodies[${i}].door`);
    const lineage = typeof b.lineage === 'string' && NAME.test(b.lineage) ? b.lineage : bad(`bodies[${i}].lineage`);
    const kinds = Array.isArray(b.kinds) && b.kinds.length && b.kinds.every(k => KINDS.includes(k as PrescriptionKind)) ? b.kinds as PrescriptionKind[] : bad(`bodies[${i}].kinds`);
    const stallMin = typeof b.stall_min === 'number' && Number.isInteger(b.stall_min) && b.stall_min >= 1 ? b.stall_min : bad(`bodies[${i}].stall_min`);
    return { id, door, lineage, kinds, stallMin };
  });
  const rawOrder = (y.order ?? {}) as Record<string, unknown>;
  const order = Object.fromEntries(KINDS.map(k => {
    const tiers = rawOrder[k];
    if (!Array.isArray(tiers) || !tiers.length) return bad(`order.${k}`);
    return [k, tiers.map((t, i) => names(t, `order.${k}[${i}]`).map(id => (ids.has(id) && bodies.find(b => b.id === id)!.kinds.includes(k) ? id : bad(`order.${k}[${i}] ${id}`))))];
  })) as unknown as Record<PrescriptionKind, string[][]>;
  const prior = y.success_prior;
  if (typeof prior !== 'number' || prior < 0 || prior > 1) bad('success_prior');
  const maxLeasesPerTask = int('max_leases_per_task');
  const maxFailuresPerBody = Math.min(maxLeasesPerTask, Math.max(1, int('max_failures_per_body', 0)));
  const rawRx = (y.rx ?? {}) as Record<string, unknown>;
  const doorPrefixes = (v: unknown, k: string): string[] =>
    (Array.isArray(v) && v.length && v.every(x => typeof x === 'string' && x.trim().length > 0) ? (v as string[]).map(x => x.trim().toLowerCase()) : bad(k));
  const rxKinds = Array.isArray(rawRx.kinds) && rawRx.kinds.length && rawRx.kinds.every(k => KINDS.includes(k as PrescriptionKind))
    ? [...new Set(rawRx.kinds as PrescriptionKind[])] : bad('rx.kinds');
  const rx: RxRoutingPolicy = { kinds: rxKinds, repairDoors: doorPrefixes(rawRx.repair_doors, 'rx.repair_doors'), implementDoors: doorPrefixes(rawRx.implement_doors, 'rx.implement_doors') };
  return { actors, cellPrefix, unpulledMin: int('unpulled_min', 0), perTickMax: int('per_tick_max'), activeMax: int('active_max'),
    maxLeasesPerTask, maxFailuresPerBody, stallTicks: int('stall_ticks'), leaseWallMin: int('lease_wall_min'),
    successWindowH: int('success_window_h'), successPrior: prior as number, bodies, brainDoors: names(y.brain_doors, 'brain_doors'), order, rx };
}
export function loadElanImplementPolicy(path = ELAN_IMPLEMENT_POLICY): ElanImplementPolicy { return parseElanImplementPolicy(readFileSync(path, 'utf8')); }

/** A board cell as the Elan reads it (only the fields the decision needs). */
export interface CellView { readonly id: string; readonly status: string; readonly owner?: string | null; readonly claimedBy?: string | null; readonly writer?: string | null; readonly updatedAt: string }
/** An open PR (the open-PR snapshot row). */
export interface PrView { readonly number: number; readonly head: string; readonly branch: string; readonly title?: string }
export interface RxTaskRef { readonly id: string; readonly organ: string; readonly symptom: string; readonly actor?: string; readonly step?: number }
export interface RxTaskInput { readonly id: string; readonly organ: string; readonly actor: string; readonly door: string; readonly kpi: string; readonly symptom: string; readonly status: string; readonly step?: number }
export interface Task { readonly cell: string; readonly pr: number | null; readonly kind: PrescriptionKind; readonly rx?: RxTaskRef }
/** A body choice: the body ⊕ (a subagent) its brain. `key` = what «tried» remembers (a subagent may come back on another brain). */
export interface BodyPick {
  readonly body: string;
  readonly door: BodyDoor;
  readonly brain?: string;
  readonly key: string;
  readonly successRate: number | null;
  readonly historyStatus: 'measured' | 'no-history';
  readonly weight: number;
}
/** One lease (the Elan's state between ticks). `holder` = the tab seat a main thread was leased in (its own hold is not «taken»). */
export interface Lease {
  readonly cell: string; readonly pr: number | null; readonly kind: PrescriptionKind; readonly body: string; readonly door: BodyDoor; readonly brain?: string;
  readonly run: string; readonly holder?: string; readonly startHead: string; readonly startedAt: string; readonly n: number;
  readonly tried: readonly string[]; readonly quietTicks: number;
  readonly rx?: RxTaskRef;
  /** tab seats this Elan itself released from the task (a main thread it re-leased away) — their leftover hold is not «taken» */
  readonly released?: readonly string[];
  /** One entry per failed run. A refused start only occupies a tried key. */
  readonly failedBodies?: readonly string[];
  /** the previous body ended and the next body's door refused — no live run; the next tick leases the body after (no second stop) */
  readonly pending?: true;
}
/** What a body's door says about one run ⊕ the PR head now. */
export interface BodyObservation {
  readonly state: 'working' | 'needs-approval' | 'ended' | 'gone';
  /** commits on the PR head since the lease's startHead (null = unknown this tick) */
  readonly commits: number | null;
  readonly head: string | null;
  readonly note?: string;
}
export interface ClosedTask { readonly cell: string; readonly outcome: 'harvest' | 'giveup' | 'yield'; readonly at: string }
/** A body door that refused a task's new lease (pool empty · door down) — the task tries the next body inside lease_wall_min. */
export interface RefusedStart { readonly cell: string; readonly key: string; readonly at: string }
/** An Rx write still owed after a body action; retained across ticks independently of live leases. */
export interface PendingRxOutcome { readonly cell: string; readonly rx: RxTaskRef; readonly outcome: 'done' | 'no-effect'; readonly why: string; readonly successionOnFailure?: boolean; readonly startedAt?: string }
export interface ElanImplementState { readonly pendingRx?: readonly PendingRxOutcome[]; readonly pendingLedger?: readonly Record<string, unknown>[]; readonly leases: readonly Lease[]; readonly closed: readonly ClosedTask[]; readonly refused?: readonly RefusedStart[] }
/** Recent outcome counts per body (from the Elan's ledger). */
export type BodyRecord = Readonly<Record<string, { readonly harvest: number; readonly ended: number }>>;
export type ElanImplementAction =
  | { do: 'lease'; cell: string; pr: number | null; kind: PrescriptionKind; rx?: RxTaskRef; pick: BodyPick; n: number; tried: readonly string[] }
  | { do: 'relet'; cell: string; pr: number | null; kind: PrescriptionKind; rx?: RxTaskRef; from: Lease; pick: BodyPick; n: number; tried: readonly string[]; why: string }
  | { do: 'yield'; cell: string; pr: number | null; from: Lease; why: string }
  | { do: 'harvest'; cell: string; pr: number | null; from: Lease; head: string; commits: number }
  | { do: 'giveup'; cell: string; pr: number | null; from?: Lease; cause?: 'exhausted' | 'completed' | 'pr-closed'; why: string }
  | { do: 'keep'; cell: string; pr: number | null; from: Lease; why: string };

const holderOf = (c: CellView): string => (c.writer || c.claimedBy || c.owner || '').trim();
const OWED_RX: ReadonlySet<string> = new Set(['open', 'assigned', 'handoff']);

/** Find an open PR whose title or branch names `cell` as a whole token (for implement leases before a PR number is bound). Pure. */
export function openPrForCell(cell: string, prs: ReadonlyMap<number, PrView>): PrView | null {
  const token = new RegExp(`(^|[^A-Za-z0-9-])${cell.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}(?=$|[^A-Za-z0-9-])`, 'u');
  for (const pr of prs.values()) if ((pr.title && token.test(pr.title)) || token.test(pr.branch)) return pr;
  return null;
}

/** Owed DSP prescriptions («implement» / «repair») mapped to lease tasks on the current board (deduped per cell). Pure. */
export function rxTasks(rows: readonly RxTaskInput[], actor: string, board: string, cells: readonly CellView[],
  prs: ReadonlyMap<number, PrView>, p: ElanImplementPolicy): Task[] {
  if (!p.rx.kinds.length) return [];
  const who = actor.trim().toUpperCase();
  const byId = new Map(cells.map(c => [c.id, c] as const));
  const seen = new Set<string>();
  const out: Task[] = [];
  for (const r of rows) {
    if (r.actor.trim().toUpperCase() !== who || !OWED_RX.has(r.status)) continue;
    const u = /^([a-z0-9-]+):([^@\s]+)@([^@\s]+)@/u.exec(r.id);
    if (!u || u[3] !== board) continue;
    const cell = byId.get(u[2]!);
    if (!cell || cell.status === 'done' || cell.status === 'green' || holderOf(cell) || seen.has(cell.id)) continue;
    const door = r.door.trim().toLowerCase();
    const isRepair = cell.id.startsWith(p.cellPrefix) || p.rx.repairDoors.some(d => door.startsWith(d));
    if (isRepair) {
      if (!p.rx.kinds.includes('repair')) continue;
      const prRaw = cell.id.startsWith(p.cellPrefix) ? Number(cell.id.slice(p.cellPrefix.length))
        : Number(/(?:pr\s*#?|#)(\d+)/iu.exec(`${r.symptom} ${r.door}`)?.[1] ?? NaN);
      if (!Number.isInteger(prRaw) || prRaw <= 0 || !prs.has(prRaw)) continue;
      seen.add(cell.id);
      out.push({ cell: cell.id, pr: prRaw, kind: 'repair', rx: { id: r.id, organ: r.organ, symptom: r.symptom, actor: r.actor, ...(r.step !== undefined ? { step: r.step } : {}) } });
      continue;
    }
    if (!p.rx.kinds.includes('implement') || !p.rx.implementDoors.some(d => door.startsWith(d))) continue;
    if (openPrForCell(cell.id, prs)) continue;
    seen.add(cell.id);
    out.push({ cell: cell.id, pr: null, kind: 'implement', rx: { id: r.id, organ: r.organ, symptom: r.symptom, actor: r.actor, ...(r.step !== undefined ? { step: r.step } : {}) } });
  }
  return out;
}

/** Cells the Elan may adopt: the prefix · not done · open PR · nobody holds it · nobody touched it for unpulled_min. Pure. */
export function adoptableTasks(cells: readonly CellView[], prs: ReadonlyMap<number, PrView>, p: ElanImplementPolicy, now: Date): Task[] {
  const out: Task[] = [];
  for (const c of cells) {
    if (!c.id.startsWith(p.cellPrefix) || c.status === 'done' || c.status === 'green') continue;
    const pr = Number(c.id.slice(p.cellPrefix.length));
    if (!Number.isInteger(pr) || !prs.has(pr) || holderOf(c)) continue;
    if (!(now.getTime() - Date.parse(c.updatedAt) >= p.unpulledMin * 60_000)) continue;
    out.push({ cell: c.id, pr, kind: 'repair' });
  }
  return out.sort((a, b) => (a.pr ?? 0) - (b.pr ?? 0)); // adoptable tasks always carry a PR number
}

/** Recent success rate and selection weight of a body (null rate + explicit no-history status when no ended leases in window). Pure. */
export const bodySelectionStats = (rec: BodyRecord, body: string, prior: number): { successRate: number | null; historyStatus: 'measured' | 'no-history'; weight: number } => {
  const r = rec[body];
  if (r && r.ended > 0) {
    const rate = r.harvest / r.ended;
    return { successRate: rate, historyStatus: 'measured', weight: rate };
  }
  return { successRate: null, historyStatus: 'no-history', weight: prior };
};

/** Success rate of a body (harvests ÷ ended · prior when no history). Pure. */
export const successRate = (rec: BodyRecord, body: string, prior: number): number =>
  bodySelectionStats(rec, body, prior).weight;

const hashDraw = (key: string): number => {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
};

/** The next body for a kind: the first tier with an untried body; inside it weighted sampling by recent success rate (ties = written order).
 *  A subagent picks the best live pace weight among the brains its door can start and it has not tried (weight ≤ 0 / absent = not
 *  now · no weights = no subagent). Pure. */
export function nextBody(p: ElanImplementPolicy, kind: PrescriptionKind, tried: readonly string[], weights: Readonly<Record<string, number>> | null, rec: BodyRecord,
  failedBodies: readonly string[] = [], rng: () => number = Math.random): BodyPick | null {
  for (const tier of p.order[kind]) {
    const picks: { pick: BodyPick; weight: number; at: number }[] = [];
    tier.forEach((id, at) => {
      if (failedBodies.filter(body => body === id).length >= p.maxFailuresPerBody) return;
      const b = p.bodies.find(x => x.id === id)!;
      const stats = bodySelectionStats(rec, b.id, p.successPrior);
      if (b.door !== 'subagent') {
        if (!tried.includes(b.id)) picks.push({ pick: { body: b.id, door: b.door, key: b.id, ...stats }, weight: stats.weight, at });
        return;
      }
      const brain = p.brainDoors.map(x => ({ x, w: weights?.[x] ?? 0 })).filter(({ x, w }) => w > 0 && !tried.includes(`${b.id}:${x}`))
        .sort((a, c) => c.w - a.w)[0]?.x;
      if (brain) picks.push({ pick: { body: b.id, door: b.door, brain, key: `${b.id}:${brain}`, ...stats }, weight: stats.weight, at });
    });
    if (!picks.length) continue;
    if (picks.length === 1) return picks[0]!.pick;
    const total = picks.reduce((sum, x) => sum + Math.max(0, x.weight), 0);
    if (total <= 0 || picks.every(x => x.weight === picks[0]!.weight)) return picks[0]!.pick;
    const u = Math.min(1 - Number.EPSILON, Math.max(0, rng()));
    let draw = u * total;
    for (const x of picks) {
      const w = Math.max(0, x.weight);
      if (w <= 0) continue;
      if (draw < w) return x.pick;
      draw -= w;
    }
    for (let idx = picks.length - 1; idx >= 0; idx--) {
      if (picks[idx]!.weight > 0) return picks[idx]!.pick;
    }
    return picks[0]!.pick;
  }
  return null;
}

export interface TickInput {
  readonly state: ElanImplementState; readonly tasks: readonly Task[]; readonly cells: ReadonlyMap<string, CellView>;
  readonly prs: ReadonlyMap<number, PrView>; readonly observe: (lease: Lease) => BodyObservation;
  readonly weights: Readonly<Record<string, number>> | null; readonly record: BodyRecord; readonly now: Date; readonly policy: ElanImplementPolicy;
}

// Legacy leases have no trustworthy per-body failure history: conservatively charge their
// earlier runs to the current body, rather than granting another brain an extra attempt.
const failedAfter = (l: Lease): readonly string[] => {
  const earlier = l.failedBodies ?? Array.from({ length: Math.max(0, l.n - (l.pending ? 0 : 1)) }, () => l.body);
  return l.pending ? earlier : [...earlier, l.body];
};

/** Decide one lease's next step (the lease graph's `decide` node). Pure. */
export function decideLease(l: Lease, cell: CellView | undefined, pr: PrView | undefined, o: BodyObservation, i: Pick<TickInput, 'weights' | 'record' | 'now' | 'policy'>): ElanImplementAction {
  const p = i.policy;
  const base = { cell: l.cell, pr: l.pr, from: l };
  if (l.pr !== null && !pr) return { do: 'giveup', ...base, cause: 'pr-closed', why: 'PR closed or merged' };
  if (!cell || cell.status === 'done' || cell.status === 'green') return { do: 'giveup', ...base, cause: 'completed', why: 'cell gone or done' };
  const holder = holderOf(cell).toUpperCase();
  const own = [l.holder ?? '', ...(l.released ?? [])].map(x => x.toUpperCase());
  if (holder && !own.includes(holder)) return { do: 'yield', ...base, why: `taken by ${holder}` };
  const replacement = () => l.n >= p.maxLeasesPerTask ? null
    : nextBody(p, l.kind, l.tried, i.weights, i.record, failedAfter(l), () => hashDraw(`${i.now.getTime()}:${l.cell}:${l.tried.join(',')}`));
  if (l.pending) {
    const next = replacement();
    return next ? { do: 'relet', ...base, kind: l.kind, ...(l.rx ? { rx: l.rx } : {}), pick: next, n: l.n + 1, tried: [...l.tried, next.key], why: 'the body before was refused' }
      : { do: 'giveup', ...base, cause: 'exhausted', why: l.n >= p.maxLeasesPerTask ? `max_leases_per_task ${p.maxLeasesPerTask}` : 'no body left' };
  }
  const ended = o.state === 'ended' || o.state === 'gone';
  const commits = o.commits ?? 0;
  const age = i.now.getTime() - Date.parse(l.startedAt);
  const overWall = age > p.leaseWallMin * 60_000;
  if (commits > 0 && (ended || overWall)) return { do: 'harvest', ...base, head: o.head ?? pr?.head ?? '', commits };
  if (commits > 0) return { do: 'keep', ...base, why: `${o.state} · ${commits} commit(s)` };
  // Commit cadence is not a liveness signal: a working body may go hours without a commit.
  // Unknown commit counts also cannot establish that an ended body produced nothing.
  if (!ended || o.commits === null) return { do: 'keep', ...base, why: o.commits === null ? 'commit count unknown' : o.state };
  const quiet = l.quietTicks + 1;
  if (quiet < p.stallTicks) return { do: 'keep', ...base, why: `ended · quiet ${quiet}/${p.stallTicks}` };
  const why = `${o.note ?? 'ended'} after a turn · 0 commits`;
  const next = replacement();
  if (!next) return { do: 'giveup', ...base, cause: 'exhausted', why: `${why} · ${l.n >= p.maxLeasesPerTask ? `max_leases_per_task ${p.maxLeasesPerTask}` : 'no body left'}` };
  return { do: 'relet', ...base, kind: l.kind, ...(l.rx ? { rx: l.rx } : {}), pick: next, n: l.n + 1, tried: [...l.tried, next.key], why };
}

/** One tick: supervise every live lease, then lease new tasks up to per_tick_max / active_max. Pure. */
export function elanImplementTick(i: TickInput): ElanImplementAction[] {
  const actions = i.state.leases.map(l => {
    const pr = l.pr !== null ? i.prs.get(l.pr) : openPrForCell(l.cell, i.prs) ?? undefined;
    const bound = l.pr === null && pr ? { ...l, pr: pr.number } : l;
    return decideLease(bound, i.cells.get(l.cell), pr, i.observe(l), i);
  });
  const busy = new Set([...i.state.leases.map(l => l.cell), ...(i.state.pendingRx ?? []).map(r => r.cell)]);
  // a harvested or given-up task is not re-adopted inside success_window_h · a yield never blocks (the hand that took it may let it go)
  const closed = new Set(i.state.closed.filter(c => c.outcome !== 'yield' && i.now.getTime() - Date.parse(c.at) < i.policy.successWindowH * 3_600_000).map(c => c.cell));
  let alive = actions.filter(a => a.do === 'keep' || a.do === 'relet').length;
  let started = 0;
  for (const t of i.tasks) {
    if (started >= i.policy.perTickMax || alive >= i.policy.activeMax) break;
    if (busy.has(t.cell) || closed.has(t.cell)) continue;
    const refusedHere = (i.state.refused ?? []).filter(r => r.cell === t.cell && i.now.getTime() - Date.parse(r.at) < i.policy.leaseWallMin * 60_000).map(r => r.key);
    const pick = nextBody(i.policy, t.kind, refusedHere, i.weights, i.record, [], () => hashDraw(`${i.now.getTime()}:${t.cell}:${refusedHere.join(',')}`));
    if (!pick) continue;   // no body now (every brain at its cap) — the task waits; nothing is closed
    actions.push({ do: 'lease', cell: t.cell, pr: t.pr, kind: t.kind, ...(t.rx ? { rx: t.rx } : {}), pick, n: 1, tried: [...refusedHere, pick.key] });
    started++; alive++;
  }
  return actions;
}

/** What a door answered for a start: the run handle ⊕ the tab seat (a main thread) · null = refused (with why). */
export type DoorStart = { readonly run: string; readonly holder?: string } | { readonly refused: string };

const released = (a: ElanImplementAction): string[] => (a.do === 'relet' ? [...new Set([...(a.from.released ?? []), ...(a.from.holder ? [a.from.holder] : [])])] : []);

/** Fold the tick's actions into the next state. Pure. */
export function applyActions(s: ElanImplementState, actions: readonly ElanImplementAction[], started: ReadonlyMap<string, DoorStart>,
  observed: ReadonlyMap<string, BodyObservation>, prs: ReadonlyMap<number, PrView>, now: Date): ElanImplementState {
  const at = now.toISOString();
  const leases: Lease[] = []; const closed = [...s.closed]; const refused = [...(s.refused ?? [])];
  for (const a of actions) {
    if (a.do === 'keep') {
      const o = observed.get(a.from.run);
      const ended = o && (o.state === 'ended' || o.state === 'gone') && o.commits !== null;
      leases.push({ ...a.from, quietTicks: ended ? a.from.quietTicks + 1 : a.from.quietTicks });
    } else if (a.do === 'lease' || a.do === 'relet') {
      const r = started.get(a.cell);
      const startHead = a.do === 'relet' ? a.from.startHead : (a.pr !== null ? prs.get(a.pr)?.head ?? '' : '');
      if (r && 'run' in r) {
        leases.push({ ...(a.do === 'relet' ? { failedBodies: failedAfter(a.from) } : {}), cell: a.cell, pr: a.pr, kind: a.kind, ...(a.rx ? { rx: a.rx } : {}), body: a.pick.body, door: a.pick.door, ...(a.pick.brain ? { brain: a.pick.brain } : {}), run: r.run,
          ...(r.holder ? { holder: r.holder } : {}), ...(released(a).length ? { released: released(a) } : {}), startHead, startedAt: at, n: a.n, tried: a.tried, quietTicks: 0 });
      } else if (a.do === 'lease') refused.push({ cell: a.cell, key: a.pick.key, at });
      else if (a.do === 'relet') {
        // the door refused this body: remembered as tried — the next tick leases the one after (the old run is already stopped)
        // n stays (a refused start is not a lease) · `released` keeps the old tab seat as the Elan's own
        leases.push({ ...a.from, failedBodies: failedAfter(a.from), run: '', tried: a.tried, pending: true, ...(released(a).length ? { released: released(a) } : {}) });
      }
    } else closed.push({ cell: a.cell, outcome: a.do, at });
  }
  const cut = now.getTime() - 24 * 3_600_000; // not-policy: the refusal memory is trimmed after a day (unit bound, not a rule)
  return { pendingRx: s.pendingRx, ...(s.pendingLedger?.length ? { pendingLedger: s.pendingLedger } : {}), leases, closed: closed.slice(-500), refused: refused.filter(r => Date.parse(r.at) >= cut).slice(-500) };
}

/** The repair goal text a capsule body (harness child · subagent) receives — the land repair unit line (kit/elan-organ form-source
 *  landRepairUnitGoal: the conductor's repair door reads it back) ⊕ the steps ⊕ a goal contract the launch door accepts. Pure. */
export function repairBrief(t: { pr: number; branch: string; head: string; cls: string; why: string; elan: string; cell: string; proofRef: string; unitLine: string }): string {
  const proof = { kind: 'test', ref: t.proofRef, command: `bun test ${t.proofRef}`, status: 'exists' };
  const contract = {
    contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
    core: [{ id: 'C1', claim: `PR #${t.pr} head gains at least one commit that repairs its refusal (${t.cls}) and its pregate-light receipt is submitted`, security4: 'none', proof }],
    edges: [{ id: 'E1', case: 'the body ends its turn with no commit', expect: 'pinned', proof }],
    universe: [{ id: 'U1', universe: 'test', event: `${t.elan} leases this body for ${t.cell}`, proof: { kind: 'synthetic', ref: `bun test ${t.proofRef}`, command: `bun test ${t.proofRef}`, status: 'exists' } }],
    proof_budget: { scenes_max: 1, seeds: 1 },
  };
  return [
    t.unitLine,
    '',
    `You are the body the ${t.elan} Elan leased for ${t.cell}. Work in your own checkout of this repository.`,
    `1. \`git fetch origin ${t.branch}\` and work on a local branch at \`origin/${t.branch}\` (head ${t.head.slice(0, 12)}).`,
    `2. Why it is refused: \`gh pr view ${t.pr} --comments\` (the newest review verdict · the newest pregate receipt) — known: ${t.cls}: ${t.why.slice(0, 200)}.`,
    '3. Fix only that. Run only the tests next to what you change (`bun test <file>`) — never the full suite or a repo-wide tsc.',
    `4. Commit (message prefix \`[${t.elan}] ${t.cell} —\`) and push with a plain \`git push origin HEAD:${t.branch}\` (never force).`,
    `5. Submit the receipt: \`eln job submit --kind pregate-light --by ${t.elan} --param pr=${t.pr} --param head=<the new head sha>\`.`,
    'Do not merge, close or comment on the PR. If you find no real defect, end with one line saying why (no commit).',
    '',
    '## CONTRACT',
    '',
    '```yaml',
    JSON.stringify(contract, null, 1),
    '```',
    '',
  ].join('\n');
}

/** The implementation goal text a leased body receives for an «implement» prescription (no PR yet). Pure. */
export function implementBrief(t: { cell: string; version: string; symptom: string; elan: string; proofRef: string }): string {
  const proof = { kind: 'test', ref: t.proofRef, command: `bun test ${t.proofRef}`, status: 'exists' };
  const contract = {
    contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
    core: [{ id: 'C1', claim: `Board cell ${t.cell} (${t.version}) opens a ready PR with verified tests`, security4: 'none', proof }],
    edges: [{ id: 'E1', case: 'the body ends its turn with no commit', expect: 'pinned', proof }],
    universe: [{ id: 'U1', universe: 'test', event: `${t.elan} leases this body for prescription on ${t.cell}`, proof: { kind: 'synthetic', ref: `bun test ${t.proofRef}`, command: `bun test ${t.proofRef}`, status: 'exists' } }],
    proof_budget: { scenes_max: 1, seeds: 1 },
  };
  return [
    `Implement board cell ${t.cell} (${t.version}).`,
    `You are the body the ${t.elan} Elan leased for ${t.cell}. Prescription: ${t.symptom.slice(0, 240)}.`,
    '1. Implement the smallest correct change for the cell, run targeted tests and light ratchets, then open one ready PR naming the cell in parentheses.',
    '2. Do not merge or close the PR. If you find no actionable defect, end with one line saying why (no commit).',
    '',
    '## CONTRACT',
    '',
    '```yaml',
    JSON.stringify(contract, null, 1),
    '```',
    '',
  ].join('\n');
}

const bodyName = (l: { body: string; brain?: string }): string => (l.brain ? `${l.body}:${l.brain}` : l.body);
export const formatAction = (a: ElanImplementAction): string => {
  switch (a.do) {
    case 'lease': return `lease ${a.cell} → ${bodyName({ body: a.pick.body, ...(a.pick.brain ? { brain: a.pick.brain } : {}) })}`;
    case 'relet': return `relet ${a.cell} ${bodyName(a.from)} → ${bodyName({ body: a.pick.body, ...(a.pick.brain ? { brain: a.pick.brain } : {}) })} (${a.why})`;
    case 'yield': return `yield ${a.cell} (${a.why})`;
    case 'harvest': return `harvest ${a.cell} ${a.pr !== null ? `#${a.pr}` : 'new-pr'} ${a.head.slice(0, 12)} · ${a.commits} commit(s) · ${bodyName(a.from)}`;
    case 'giveup': return `giveup ${a.cell} (${a.why})`;
    case 'keep': return `keep ${a.cell} ${bodyName(a.from)} (${a.why})`;
  }
};
