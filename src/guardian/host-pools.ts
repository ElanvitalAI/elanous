// HOST-POOL-SEPARATION-LEDGER (0.4.23 P0) — GUARDIAN keeps the gate pool and the implementation (hand · fleet) pool apart by load.
// S: gate hosts and implementation hosts were picked from lists (env · cron lines · hand-typed --host) and a host could serve both.
// C: one host in both pools under load starved both — a pregate and a hand fought for the same cores, and nobody moved it.
// Q: where are the pools defined, and who moves a host between them when load says so?
// A: the pools are ledger rows (graphs/policies/host-registry.yaml `host_pools` · a pool = the hosts carrying its tag). Each tick
//    GUARDIAN plans moves from the registry rows' measured load (load1 / cores):
//      · overlap — a host in two pools whose load passes a pool's load_max stays only in the pool with the fewest other members
//                  (ledger order on a tie) · a host in two pools under every load_max is left as it is · one high reading takes no
//                  role: the load must stay over load_max for overload_after_min. A host split off comes back after a quiet
//                  interval that one short peak does not start again, and at the latest after away_max_min
//      · borrow  — a pool with no member under its load_max takes the least-loaded measured host of another pool that still keeps
//                  min_hosts members · the tag moves (removed there, added here), so the pools stay separate
//    and applies each move as one registry `tag` write by GUARDIAN (src/resource-ledger/host-registry.ts writeHost).
// 세 얼굴: 관측 = the tick's report (pools · moves · results) ⊕ {stateRoot}/host-registry/reconcile/pools.json · 판단 근거 = the pool rows ⊕
//          each host's load1 · cores · tags · 수복과 인계 = a move is a registry write (audit row) · an unmeasured host is never lent.
import { loadHostTagSchema, selectFrom, type HostPoolRule, type HostTagSchema } from '../kit/resource-facts/host-tags.js';
import { hostCostClass } from '../kit/resource-facts/cost-class.js';
import type { HostFact } from '../kit/resource-facts/types.js';
import { liveRegistryFacts, writeHost, type HostWrite, type HostWritePlan } from '../resource-ledger/host-registry.js';

/** One pulse's host observation. A missing or unreachable sample is not evidence of idleness. */
export interface ReviewSample {
  readonly at: string;
  readonly load1: number | null;
  readonly ncpu: number | null;
  readonly memAvailGb: number | null;
  readonly reachable: boolean;
}

export interface ReviewWindow {
  readonly measured: boolean;
  readonly idle: boolean | null;
  readonly maxLoadPerCore: number | null;
  readonly minFreeMemoryGb: number | null;
  readonly samples: number;
  readonly why: string;
}

/**
 * Summarize observations spanning a complete review window. Samples must cover
 * both ends, with no gap longer than maxGapMin. In particular, the current
 * pulse alone cannot establish that a machine was idle for two hours.
 */
export function measureReviewWindow(samples: readonly ReviewSample[], now: Date, windowMin: number, maxGapMin: number, idleRatio: number): ReviewWindow {
  const end = now.getTime(), start = end - windowMin * 60_000, gap = maxGapMin * 60_000;
  const unknown = (why: string, count = 0): ReviewWindow => ({ measured: false, idle: null, maxLoadPerCore: null, minFreeMemoryGb: null, samples: count, why });
  if (![end, windowMin, maxGapMin, idleRatio].every(Number.isFinite) || windowMin <= 0 || maxGapMin <= 0 || idleRatio < 0) return unknown('invalid window policy');
  const ordered = samples.map(s => ({ s, t: Date.parse(s.at) })).filter(x => Number.isFinite(x.t) && x.t <= end).sort((a, b) => a.t - b.t);
  const before = ordered.filter(x => x.t <= start).at(-1);
  const window = [...(before ? [before] : []), ...ordered.filter(x => x.t > start)];
  if (!before || !window.length || start - before.t > gap || end - window[window.length - 1]!.t > gap || window.some((x, i) => i > 0 && x.t - window[i - 1]!.t > gap)) return unknown('incomplete observation window', window.length);
  const valid = window.every(({ s }) => s.reachable && typeof s.load1 === 'number' && Number.isFinite(s.load1) && s.load1 >= 0 && typeof s.ncpu === 'number' && Number.isFinite(s.ncpu) && s.ncpu > 0 && typeof s.memAvailGb === 'number' && Number.isFinite(s.memAvailGb) && s.memAvailGb >= 0);
  if (!valid) return unknown('unreachable or invalid host observation', window.length);
  const maxLoadPerCore = Math.max(...window.map(({ s }) => s.load1! / s.ncpu!));
  return { measured: true, idle: maxLoadPerCore <= idleRatio, maxLoadPerCore, minFreeMemoryGb: Math.min(...window.map(({ s }) => s.memAvailGb!)), samples: window.length, why: 'complete observation window' };
}

export interface HostPoolMove {
  readonly host: string;
  readonly kind: 'overlap' | 'borrow' | 'return';
  readonly addTags: readonly string[];
  readonly removeTags: readonly string[];
  readonly reason: string;
}

export interface HostPoolPlan {
  /** Pool id → member hosts after the planned moves (ledger order of pools · host order of the rows). */
  readonly pools: Readonly<Record<string, readonly string[]>>;
  readonly moves: readonly HostPoolMove[];
  readonly observations: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
}

const loadOf = (h: HostFact): number | null =>
  typeof h.load1 === 'number' && Number.isFinite(h.load1) && h.load1 >= 0 && typeof h.ncpu === 'number' && h.ncpu > 0 ? h.load1 / h.ncpu : null;

/** Pure: the pool moves GUARDIAN makes this tick. */
type Loan = { removedAt?: string; removedLoad?: number; lowSince?: string; highSince?: string; highAt?: string; peakSince?: string; returnedAt?: string; waitMin?: number; reason?: string; returnReason?: string };
const readLoans = (h: HostFact): Record<string, Loan> => {
  const raw = h.guardian?.poolLoans;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, Loan> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
    const x = v as Record<string, unknown>;
    if (Object.keys(x).some(key => !['removedAt', 'removedLoad', 'lowSince', 'highSince', 'highAt', 'peakSince', 'returnedAt', 'waitMin', 'reason', 'returnReason'].includes(key))) continue;
    if (['removedAt', 'lowSince', 'highSince', 'highAt', 'peakSince', 'returnedAt'].some(key => x[key] !== undefined && (typeof x[key] !== 'string' || !Number.isFinite(Date.parse(x[key] as string))))) continue;
    if (x.removedLoad !== undefined && (typeof x.removedLoad !== 'number' || !Number.isFinite(x.removedLoad) || x.removedLoad < 0)) continue;
    if (x.waitMin !== undefined && (typeof x.waitMin !== 'number' || !Number.isFinite(x.waitMin) || x.waitMin <= 0)) continue;
    if (x.reason !== undefined && typeof x.reason !== 'string') continue;
    if (x.returnReason !== undefined && typeof x.returnReason !== 'string') continue;
    out[k] = x as Loan;
  }
  return out;
};

export function planHostPools(hosts: readonly HostFact[], schema: HostTagSchema, now = new Date()): HostPoolPlan {
  const pools: readonly HostPoolRule[] = schema.hostPools ?? [];
  const rows = hosts.map(h => ({ fact: h, host: h.host, tags: [...(h.tags ?? [])], state: h.state ?? 'active', registryHealth: h.registryHealth ?? 'ready' }));
  const member = new Map<string, Set<string>>();
  for (const p of pools) member.set(p.id, new Set(selectFrom(rows, p.tag, schema).map(r => r.host)));
  const byHost = new Map(rows.map(r => [r.host, r.fact]));
  const over = (host: string, p: HostPoolRule): boolean => { const l = loadOf(byHost.get(host)!); return l !== null && l > p.loadMax; };
  const available = (host: string, p: HostPoolRule): boolean => { const l = loadOf(byHost.get(host)!); return l !== null && l <= p.loadMax; };
  const moves: HostPoolMove[] = [];
  const loans = new Map(rows.map(r => [r.host, readLoans(r.fact)]));
  const originals = new Map(rows.map(r => [r.host, JSON.stringify(loans.get(r.host))]));
  const ready = (h: HostFact) => (h.state ?? 'active') === 'active' && (h.registryHealth ?? 'ready') === 'ready';
  const stamp = now.toISOString();

  // 1. overlap: an overloaded host in two or more pools keeps only the pool that needs it most.
  for (const r of rows) {
    const mine = pools.filter(p => member.get(p.id)!.has(r.host)), records = loans.get(r.host)!;
    const both = ready(r.fact) && mine.length > 1;
    let lasting = false;
    for (const p of pools) {
      const seen = records[p.tag];
      if (both && mine.includes(p) && over(r.host, p)) {
        // The time of the reading itself, so the same reading looked at twice does not count as a second one.
        const readAt = Number.isFinite(Date.parse(r.fact.loadAt ?? '')) ? Math.min(Date.parse(r.fact.loadAt!), now.getTime()) : now.getTime();
        const since = Date.parse(seen?.highSince ?? ''), last = Date.parse(seen?.highAt ?? ''), need = (p.overloadAfterMin ?? 0) * 60_000;
        // Two high readings with a long hole between them prove no lasting load.
        const goesOn = Number.isFinite(since) && Number.isFinite(last) && since <= last && readAt - last <= need / 2;
        const highSince = goesOn ? since : readAt;
        if (need > 0) records[p.tag] = { ...seen, highSince: new Date(highSince).toISOString(), highAt: new Date(Math.max(readAt, goesOn ? last : readAt)).toISOString() };
        lasting ||= readAt - highSince >= need;
      } else if (seen?.highSince || seen?.highAt) {
        const { highSince: _since, highAt: _at, ...rest } = seen;
        if (Object.keys(rest).length) records[p.tag] = rest; else delete records[p.tag];
      }
    }
    if (!lasting) continue;
    const keep = mine.reduce((best, p) => (member.get(p.id)!.size < member.get(best.id)!.size ? p : best));
    const drop = mine.filter(p => p !== keep);
    for (const p of drop) {
      member.get(p.id)!.delete(r.host);
      const previous = loans.get(r.host)![p.tag];
      // «Right away» is measured with the wait this host last served, not the base wait: 45 min after a 60-min wait is still a repeat.
      const served = (previous?.waitMin ?? p.returnAfterMin) * 60_000;
      const recent = previous?.returnedAt && now.getTime() - Date.parse(previous.returnedAt) >= 0 && now.getTime() - Date.parse(previous.returnedAt) < served;
      loans.get(r.host)![p.tag] = { removedAt: stamp, removedLoad: loadOf(r.fact)!, waitMin: recent ? Math.min((previous?.waitMin ?? p.returnAfterMin) * 2, p.returnWaitMaxMin ?? Infinity) : p.returnAfterMin,
        reason: `overlap at load ${loadOf(r.fact)!.toFixed(2)}; kept ${keep.id}` };
    }
    moves.push({ host: r.host, kind: 'overlap', addTags: [], removeTags: drop.map(p => p.tag),
      reason: `host-pools: ${r.host} in ${mine.map(p => p.id).join(' + ')} at load ${loadOf(r.fact)!.toFixed(2)} — kept in ${keep.id}` });
  }

  // 2. Observe a continuous low-load interval on the row; invalid/missing samples reset it.
  const gate = pools.find(p => p.id === 'gate');
  const implementation = pools.find(p => p.id === 'implementation');
  for (const r of rows) {
    const records = loans.get(r.host)!;
    for (const p of pools) {
      const record = records[p.tag];
      const lend = p === implementation && gate && member.get(gate.id)!.has(r.host) && !member.get(p.id)!.has(r.host) && hostCostClass(r.fact) === 0;
      const pending = !!record?.removedAt && !member.get(p.id)!.has(r.host);
      if (!pending && !lend) continue;
      const load = loadOf(r.fact);
      // A role taken for load (not one a review took back) is away for away_max_min at the most: the placer refuses a busy machine itself.
      const awayMs = record?.removedAt && record.removedLoad !== undefined ? now.getTime() - Date.parse(record.removedAt) : 0;
      if (pending && p.awayMaxMin !== undefined && awayMs >= p.awayMaxMin * 60_000 && ready(r.fact) && load !== null && load <= p.loadMax && !moves.some(m => m.host === r.host)) {
        member.get(p.id)!.add(r.host);
        const reason = `host-pools: return ${p.id} after ${Math.floor(awayMs / 60_000)} min away, load ${load.toFixed(2)}`;
        const { lowSince: _low, peakSince: _peak, ...rest } = record!;
        records[p.tag] = { ...rest, returnedAt: stamp, returnReason: reason };
        moves.push({ host: r.host, kind: 'return', addTags: [p.tag], removeTags: [], reason });
        continue;
      }
      if (!ready(r.fact) || load === null || load > p.returnLoad) {
        if (record?.lowSince) {
          const peakSince = record.peakSince ?? stamp;
          const short = ready(r.fact) && load !== null && p.returnPeakMaxMin !== undefined && now.getTime() - Date.parse(peakSince) < p.returnPeakMaxMin * 60_000;
          const { lowSince: _low, peakSince: _peak, ...rest } = record;
          records[p.tag] = short ? { ...record, peakSince } : rest;
        }
        continue;
      }
      // The registry health changed after the quiet interval began (down, retired, restored): the interval starts again now. A host
      // that is not ready cannot be written, so its old lowSince may still be on the row when it comes back.
      const healthAt = Date.parse(r.fact.registryHealthAt ?? '');
      const stale = !!record?.lowSince && Number.isFinite(healthAt) && healthAt > Date.parse(record.lowSince);
      const { peakSince: _peak, ...quiet } = record ?? {};
      const next: Loan = { ...quiet, lowSince: stale ? stamp : record?.lowSince ?? stamp };
      records[p.tag] = next;
      const elapsed = now.getTime() - Date.parse(next.lowSince!);
      // A wait written before the cap existed (240 min on 12-28) is served no longer than the cap.
      if (elapsed < Math.min(next.waitMin ?? p.returnAfterMin, p.returnWaitMaxMin ?? Infinity) * 60_000 || elapsed < 0 || moves.some(m => m.host === r.host)) continue;
      member.get(p.id)!.add(r.host);
      const reason = `host-pools: ${pending ? 'return' : 'lend'} ${p.id} after ${Math.floor(elapsed / 60_000)} min at or below ${p.returnLoad}`;
      records[p.tag] = { ...next, returnedAt: stamp, lowSince: undefined, returnReason: reason };
      moves.push({ host: r.host, kind: 'return', addTags: [p.tag], removeTags: [], reason });
    }
  }

  // 2. borrow: a pool with no member under its load_max takes the least-loaded host of a pool that keeps min_hosts.
  for (const p of pools) {
    if ([...member.get(p.id)!].some(h => available(h, p))) continue;
    let pick: { host: string; from: HostPoolRule; load: number } | null = null;
    for (const q of pools) {
      if (q === p) continue;
      const room = [...member.get(q.id)!].filter(h => available(h, q));
      if (member.get(q.id)!.size - 1 < q.minHosts) continue;
      for (const h of room) {
        const load = loadOf(byHost.get(h)!);
        if (load === null || !ready(byHost.get(h)!) || load > p.loadMax || member.get(p.id)!.has(h) || moves.some(m => m.host === h)) continue;
        if (!pick || load < pick.load || (load === pick.load && h < pick.host)) pick = { host: h, from: q, load };
      }
    }
    if (!pick) continue;
    member.get(pick.from.id)!.delete(pick.host);
    member.get(p.id)!.add(pick.host);
    moves.push({ host: pick.host, kind: 'borrow', addTags: [p.tag], removeTags: [pick.from.tag],
      reason: `host-pools: ${p.id} has no host under load ${p.loadMax} — borrowed ${pick.host} (load ${pick.load.toFixed(2)}) from ${pick.from.id}` });
  }

  const order = new Map(rows.map((r, i) => [r.host, i]));
  const observations = Object.fromEntries(rows.filter(r => JSON.stringify(loans.get(r.host)) !== originals.get(r.host)).map(r => [r.host, loans.get(r.host)!]));
  return { pools: Object.fromEntries(pools.map(p => [p.id, [...member.get(p.id)!].sort((a, b) => order.get(a)! - order.get(b)!)])), moves, observations };
}

export interface HostPoolDeps {
  readonly facts?: () => { active: HostFact[]; retired: HostFact[] };
  readonly write?: (w: HostWrite) => HostWritePlan;
  readonly schema?: HostTagSchema;
  readonly now?: Date;
  /** Apply the moves (the guardian graph does) · false = report only. */
  readonly apply?: boolean;
}

export interface HostPoolReport extends HostPoolPlan {
  readonly at: string;
  readonly results: ReadonlyArray<{ host: string; kind: HostPoolMove['kind']; result: string; why: string }>;
}

/** GUARDIAN's pool tick: read the registry rows, plan, apply each move as one registry tag write. */
export function rebalanceHostPools(deps: HostPoolDeps = {}): HostPoolReport {
  const schema = deps.schema ?? loadHostTagSchema();
  const now = deps.now ?? new Date();
  const active = (deps.facts ?? (() => liveRegistryFacts(now)))().active;
  const byHost = new Map(active.map(h => [h.host, h]));
  const plan = planHostPools(active, schema, now);
  const by = schema.guardianWriters[0] ?? 'GUARDIAN';
  const write = deps.write ?? ((w: HostWrite) => writeHost(w, { now, schema }));
  const results = deps.apply ? plan.moves.map(m => {
    const prevRoles = byHost.get(m.host)?.roles ?? [];
    const removed = new Set(m.removeTags.filter(t => t.startsWith('role:')).map(t => t.slice(5)));
    const added = m.addTags.filter(t => t.startsWith('role:')).map(t => t.slice(5));
    const roles = [...new Set([...prevRoles.filter(r => !removed.has(r)), ...added])].sort();
    const r = write({ poolLoans: plan.observations[m.host] ?? readLoans(byHost.get(m.host)!), op: 'tag', host: m.host, by, reason: m.reason, addTags: m.addTags, removeTags: m.removeTags, roles });
    return { host: m.host, kind: m.kind, result: r.result, why: r.why };
  }) : [];
  if (deps.apply) for (const [host, poolLoans] of Object.entries(plan.observations)) {
    if (plan.moves.some(m => m.host === host)) continue;
    write({ op: 'tag', host, by, reason: 'host-pools: update low-load observation', poolLoans });
  }
  return { at: now.toISOString(), ...plan, results };
}

/** An act stays pending until a subsequent review can measure the same check wait. */
export interface RoleReviewAct {
  host: string;
  tag: string;
  at: string;
  baselineWaitMin: number;
  reason: string;
  undo: string;
}
export interface MachineReviewState {
  at: string | null;
  pending: RoleReviewAct[];
  holds: Record<string, string>;
  rows: MachineReviewRow[];
}
export interface MachineReviewRow {
  host: string;
  roles: readonly string[];
  registryReason: string | null;
  window: ReviewWindow;
  work: { placed: number; finished: number | null };
  stages: unknown;
  checkWaitMin: number | null;
  decision: 'keep' | 'add role' | 'remove role' | 'give back' | 'replace' | 'unmeasured';
  reason: string;
  undo?: string;
  result?: string;
}
export interface MachineReviewInput {
  host: HostFact;
  samples: readonly ReviewSample[];
  work: { placed: number; finished: number | null };
  registryReason: string | null;
  checkWaitMin: number | null;
}
export interface MachineReviewPolicy {
  reviewEveryMin: number;
  maxGapMin: number;
  idleRatio: number;
  checkWaitRiseMaxMin: number;
  holdAfterUndoMin: number;
}
export interface MachineReviewPorts {
  /** Reads the registry again immediately before any act. */
  current(host: string): HostFact | null;
  /** A tag write must be guarded under the registry lock by the implementation. */
  role(host: HostFact, tag: string, add: boolean, reason: string): boolean;
  /** Must use the existing guarded spot retirement door, never a cloud actuator directly. */
  spot(host: HostFact, reason: string): boolean;
  card(host: HostFact, row: MachineReviewRow): boolean;
}

/**
 * Review one complete observation window. Ports are deliberately narrow: this
 * function has no buy, fixed-host stop, or arbitrary-role operation. Caller is
 * responsible for retaining the returned state in the guardian's state file.
 */
export function reviewMachines(now: Date, previous: MachineReviewState, input: readonly MachineReviewInput[], schema: HostTagSchema,
  stages: unknown, policy: MachineReviewPolicy, ports: MachineReviewPorts): { ran: boolean; state: MachineReviewState } {
  const ms = +now, prior = previous.at ? Date.parse(previous.at) : NaN;
  if (!Number.isFinite(ms) || ![policy.reviewEveryMin, policy.maxGapMin, policy.idleRatio, policy.checkWaitRiseMaxMin, policy.holdAfterUndoMin].every(Number.isFinite)
    || policy.reviewEveryMin <= 0 || policy.maxGapMin <= 0 || policy.idleRatio < 0 || policy.checkWaitRiseMaxMin < 0 || policy.holdAfterUndoMin < 0) throw new Error('invalid machine review policy');
  if (Number.isFinite(prior) && (ms < prior || ms - prior < policy.reviewEveryMin * 60_000)) return { ran: false, state: previous };
  const tag = schema.hostPools?.find(p => p.id === 'implementation')?.tag;
  const role = tag?.startsWith('role:') ? tag.slice(5) : null;
  const pending = [...previous.pending], holds = { ...previous.holds }, rows: MachineReviewRow[] = [];
  for (const item of input) {
    const h = item.host;
    const window = measureReviewWindow(item.samples, now, policy.reviewEveryMin, policy.maxGapMin, policy.idleRatio);
    const row: MachineReviewRow = { host: h.host, roles: h.roles ?? [], registryReason: item.registryReason, window, work: item.work,
      stages, checkWaitMin: item.checkWaitMin, decision: 'keep', reason: 'role remains appropriate' };
    rows.push(row);
    try {
      const live = ports.current(h.host);
      if (!live || live.state === 'retired' || live.state === 'removed' || live.registryHealth === 'down' || !window.measured) {
        row.decision = 'unmeasured'; row.reason = 'host unavailable or incomplete observation window'; continue;
      }
      const act = pending.find(a => a.host === h.host);
      const wait = item.checkWaitMin;
      if (act) {
        if (typeof wait !== 'number' || !Number.isFinite(wait) || wait < 0) { row.decision = 'unmeasured'; row.reason = 'check wait unmeasured after role addition'; continue; }
        const detail = `check wait before=${act.baselineWaitMin} min, after=${wait} min, allowed rise=${policy.checkWaitRiseMaxMin} min`;
        if (wait - act.baselineWaitMin > policy.checkWaitRiseMaxMin) {
          row.decision = 'remove role'; row.reason = `undone: checks slower; ${detail}`; row.undo = `add ${act.tag} after hold`;
          // Only undo the exact pool role that was recorded, and do not overwrite another writer's new role assignment.
          if (act.tag !== tag || !role || !live.roles.includes(role as any)) { row.decision = 'unmeasured'; row.reason = `cannot safely undo: ${detail}`; continue; }
          if (ports.role(live, act.tag, false, `${row.reason}; undo: ${row.undo}`)) {
            row.result = 'applied'; holds[`${h.host}:${act.tag}`] = new Date(ms + policy.holdAfterUndoMin * 60_000).toISOString(); pending.splice(pending.indexOf(act), 1);
          } else row.result = 'refused';
        } else { row.reason = `checks did not get slower beyond policy; ${detail}`; pending.splice(pending.indexOf(act), 1); }
        continue;
      }
      if (!window.idle || item.work.placed > 0 || (item.work.finished !== null && item.work.finished > 0)) continue;
      if (h.preemptible) {
        row.decision = 'give back'; row.reason = 'idle spot; existing step-down door must verify demand and drain'; row.undo = 'request replacement through normal spot policy';
        row.result = ports.spot(live, row.reason) ? 'requested' : 'refused'; continue;
      }
      if (h.paid) {
        row.decision = 'replace'; row.reason = 'idle fixed machine; OP decision required, no stop or purchase'; row.result = ports.card(live, row) ? 'card sent' : 'card refused'; continue;
      }
      if (!role || !tag || h.hq || live.roles.includes(role as any)) continue;
      row.decision = 'add role';
      row.reason = `idle throughout ${policy.reviewEveryMin} min, load/core max=${window.maxLoadPerCore}, free GB min=${window.minFreeMemoryGb}; finished work=${item.work.finished ?? 'unmeasured'}`;
      row.undo = `remove ${tag}`;
      const held = Date.parse(holds[`${h.host}:${tag}`] ?? '');
      if (Number.isFinite(held) && ms < held) { row.result = 'held after undo'; continue; }
      if (typeof wait !== 'number' || !Number.isFinite(wait) || wait < 0) { row.result = 'held: check wait unmeasured'; continue; }
      if (ports.role(live, tag, true, `${row.reason}; undo: ${row.undo}`)) {
        row.result = 'applied'; pending.push({ host: h.host, tag, at: now.toISOString(), baselineWaitMin: wait, reason: row.reason, undo: row.undo });
      } else row.result = 'refused';
    } catch (e) { row.decision = 'unmeasured'; row.reason = `review failed: ${String(e)}`; }
  }
  return { ran: true, state: { at: now.toISOString(), pending, holds, rows } };
}
