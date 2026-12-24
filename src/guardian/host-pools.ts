// HOST-POOL-SEPARATION-LEDGER (0.4.23 P0) — GUARDIAN keeps the gate pool and the implementation (hand · fleet) pool apart by load.
// S: gate hosts and implementation hosts were picked from lists (env · cron lines · hand-typed --host) and a host could serve both.
// C: one host in both pools under load starved both — a pregate and a hand fought for the same cores, and nobody moved it.
// Q: where are the pools defined, and who moves a host between them when load says so?
// A: the pools are ledger rows (graphs/policies/host-registry.yaml `host_pools` · a pool = the hosts carrying its tag). Each tick
//    GUARDIAN plans moves from the registry rows' measured load (load1 / cores):
//      · overlap — a host in two pools whose load passes a pool's load_max stays only in the pool with the fewest other members
//                  (ledger order on a tie) · a host in two pools under every load_max is left as it is
//      · borrow  — a pool with no member under its load_max takes the least-loaded measured host of another pool that still keeps
//                  min_hosts members · the tag moves (removed there, added here), so the pools stay separate
//    and applies each move as one registry `tag` write by GUARDIAN (src/resource-ledger/host-registry.ts writeHost).
// 세 얼굴: 관측 = the tick's report (pools · moves · results) ⊕ {stateRoot}/host-registry/reconcile/pools.json · 판단 근거 = the pool rows ⊕
//          each host's load1 · cores · tags · 수복과 인계 = a move is a registry write (audit row) · an unmeasured host is never lent.
import { loadHostTagSchema, selectFrom, type HostPoolRule, type HostTagSchema } from '../kit/resource-facts/host-tags.js';
import type { HostFact } from '../kit/resource-facts/types.js';
import { liveRegistryFacts, writeHost, type HostWrite, type HostWritePlan } from '../resource-ledger/host-registry.js';

export interface HostPoolMove {
  readonly host: string;
  readonly kind: 'overlap' | 'borrow';
  readonly addTags: readonly string[];
  readonly removeTags: readonly string[];
  readonly reason: string;
}

export interface HostPoolPlan {
  /** Pool id → member hosts after the planned moves (ledger order of pools · host order of the rows). */
  readonly pools: Readonly<Record<string, readonly string[]>>;
  readonly moves: readonly HostPoolMove[];
}

const loadOf = (h: HostFact): number | null =>
  typeof h.load1 === 'number' && Number.isFinite(h.load1) && typeof h.ncpu === 'number' && h.ncpu > 0 ? h.load1 / h.ncpu : null;

/** Pure: the pool moves GUARDIAN makes this tick. */
export function planHostPools(hosts: readonly HostFact[], schema: HostTagSchema): HostPoolPlan {
  const pools: readonly HostPoolRule[] = schema.hostPools ?? [];
  const rows = hosts.map(h => ({ fact: h, host: h.host, tags: [...(h.tags ?? [])], state: h.state ?? 'active', registryHealth: h.registryHealth ?? 'ready' }));
  const member = new Map<string, Set<string>>();
  for (const p of pools) member.set(p.id, new Set(selectFrom(rows, p.tag, schema).map(r => r.host)));
  const byHost = new Map(rows.map(r => [r.host, r.fact]));
  const over = (host: string, p: HostPoolRule): boolean => { const l = loadOf(byHost.get(host)!); return l !== null && l > p.loadMax; };
  const available = (host: string, p: HostPoolRule): boolean => { const l = loadOf(byHost.get(host)!); return l !== null && l <= p.loadMax; };
  const moves: HostPoolMove[] = [];

  // 1. overlap: an overloaded host in two or more pools keeps only the pool that needs it most.
  for (const r of rows) {
    const mine = pools.filter(p => member.get(p.id)!.has(r.host));
    if (mine.length < 2 || !mine.some(p => over(r.host, p))) continue;
    const keep = mine.reduce((best, p) => (member.get(p.id)!.size < member.get(best.id)!.size ? p : best));
    const drop = mine.filter(p => p !== keep);
    for (const p of drop) member.get(p.id)!.delete(r.host);
    moves.push({ host: r.host, kind: 'overlap', addTags: [], removeTags: drop.map(p => p.tag),
      reason: `host-pools: ${r.host} in ${mine.map(p => p.id).join(' + ')} at load ${loadOf(r.fact)!.toFixed(2)} — kept in ${keep.id}` });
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
        if (load === null || load > p.loadMax || member.get(p.id)!.has(h) || moves.some(m => m.kind === 'borrow' && m.host === h)) continue;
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
  return { pools: Object.fromEntries(pools.map(p => [p.id, [...member.get(p.id)!].sort((a, b) => order.get(a)! - order.get(b)!)])), moves };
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
  const plan = planHostPools(active, schema);
  const by = schema.guardianWriters[0] ?? 'GUARDIAN';
  const write = deps.write ?? ((w: HostWrite) => writeHost(w, { now, schema }));
  const results = deps.apply ? plan.moves.map(m => {
    const prevRoles = byHost.get(m.host)?.roles ?? [];
    const removed = new Set(m.removeTags.filter(t => t.startsWith('role:')).map(t => t.slice(5)));
    const added = m.addTags.filter(t => t.startsWith('role:')).map(t => t.slice(5));
    const roles = [...new Set([...prevRoles.filter(r => !removed.has(r)), ...added])].sort();
    const r = write({ op: 'tag', host: m.host, by, reason: m.reason, addTags: m.addTags, removeTags: m.removeTags, ...(prevRoles.length ? { roles } : {}) });
    return { host: m.host, kind: m.kind, result: r.result, why: r.why };
  }) : [];
  return { at: now.toISOString(), ...plan, results };
}
