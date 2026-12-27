// loop-agent/v3/listed-tick — ONE listed-body tick (the shared door `eln loop agent <id> tick` for an agent.yaml body walked by kind
// runners): lease the resident brain's picks → walk the body (each node sees the picks bound to it · actions[].node) → tick file →
// the resident organ pass (runListedElan) with the walk's pick results → settle the lease. cli.ts calls this; the scenes call the
// same function with stub runners and a stub brain (ELAN-BRAIN-RESULT-WIRING r1: the scene runs the real entry, not a re-built order).
//
// 세 얼굴: 관측 = <home>/elan-picks.json (picks · leasedAt · leases) ⊕ organ-observe.json brainPick ⊕ elan-state outcomes /
//   판단 근거 = agent.yaml actions[].node ⊕ elan.brain policies / 수복과 인계 = a crash mid-walk leaves the lease → the next tick
//   re-runs the same picks (the node's rows are keyed by the pick stamp — no double act) · after the lease limit the picks are
//   dropped with a reason line (never silently).
import { withTickBudget, type TickBudget } from '../../kit/tick-clock/index.js';
import type { ElanOrganDeps } from '../../kit/elan-resident/index.js';
import { listedKpis } from './listed.js';
import type { CompiledAgent } from './agent-yaml.js';
import type { BodyNodeRun, KindRunner } from './kind-runners.js';

const elan_has = (c: CompiledAgent): boolean => !!c.elan?.contract;

export interface ListedTickResult {
  readonly walked: { readonly runs: BodyNodeRun[]; readonly failed: Error | null };
  readonly elanPass: unknown;
  readonly picks: readonly string[];
}

export async function runListedTick(o: {
  readonly agentId: string; readonly stateRoot: string; readonly home: string; readonly compiled: CompiledAgent; readonly level: string;
  readonly wall: TickBudget<never>; readonly startedMs: number;
  readonly scalePorts?: import('./scale-dispatch.js').ScaleDispatchPorts;
  readonly runners?: Readonly<Record<string, KindRunner>>;
  /** the organ pass ports (live: liveElanOrganDeps) · the incident post · the clock of the organ pass (tests) */
  readonly deps: () => Promise<ElanOrganDeps>;
  readonly supervisor: string;
  readonly post?: (key: string, to: string, body: string) => void;
  readonly now?: () => Date;
  /** the walk's clock for every node (scenes) · absent = each runner reads its own clock */
  readonly nowMs?: number;
}): Promise<ListedTickResult> {
  const { runAgentBody, writeWalkTickFile } = await import('./kind-runners.js');
  const c = { ...o.compiled, kpis: listedKpis(o.compiled, o.stateRoot, o.startedMs) };
  const clock = o.now ?? (() => new Date());
  const dec = c.elan?.contract ? await import('../../kit/elan-resident/declared.js') : null;
  const pulse = await import('../../kit/elan-resident/pulse.js');
  const maxAgeMin = c.policies.elan_kpi_max_age_min ?? 60; // not-policy: fallback = guardian's elan_kpi_max_age_min
  // ELAN-BRAIN-RESULT-WIRING r1 m1: lease, never take — the picks stay on disk (in flight) until this tick settles them
  const lease = dec ? pulse.leasePulseElanPicks(o.stateRoot, o.agentId, o.startedMs, maxAgeMin) : { at: null, picks: [] };
  const queued = lease.picks;
  // Revalidate the lease against today's contract. A removed organ may still have a routine body node.
  const organs = new Set(Object.values(c.elan?.contract?.organs ?? {}).flat());
  const bound = c.actions.filter(a => a.node && organs.has(a.id));
  const actionNodes = Object.fromEntries(bound.map(a => [a.id, a.node!]));
  const walk = () => withTickBudget(o.wall, () => runAgentBody({ agentId: o.agentId, stateRoot: o.stateRoot, ...(o.nowMs !== undefined ? { nowMs: o.nowMs } : {}), body: c.body,
    ...(o.scalePorts ? { scalePorts: o.scalePorts } : {}), ...(o.runners ? { runners: o.runners } : {}), ...(dec ? { picks: queued, actionNodes } : {}) }));
  const recovery = dec ? await dec.runListedGraphRefresh({ picks: queued, agentId: o.agentId, graphOrgans: c.elan!.contract!.graphOrgans,
    home: o.home, nowMs: o.startedMs, maxAgeMin, walk }) : null;
  const walked = recovery ? recovery.walked : await walk();
  // TC-SUPER-AGENT-TICK: the walk leaves one tick record (goal file) unless a node already wrote it this tick
  try { writeWalkTickFile({ home: o.home, agentId: o.agentId, level: o.level, kpi: c.kpis[0], startedMs: o.startedMs, now: clock(), runs: walked.runs, failed: walked.failed }); } catch { /* the registry's goal deadline reports a missing file */ }
  // ELAN-JUDGE-REVIEW: a listed body with `elan:` is a resident Elan — one organ pass after the walk · fail-open
  let elanPass: unknown = null;
  let picks: readonly string[] = [];
  // r1d should ①: settle only once the pick results reached the brain's table (organ pass returned) — a skipped or failed pass keeps
  // the lease, so the next tick re-runs the same stamped picks (idempotent rows) and records their outcome
  let recorded = !(dec && elan_has(c));
  const elan = c.elan;
  if (dec && elan?.contract && o.wall.hasTime()) {
    try {
      const tickNow = clock();
      // one consumer for every listed body — an action's declared node acted = the act · a leased pick gets that node's result
      const w = dec.walkPickResults({ picks: queued, actions: bound, ran: walked.runs, at: tickNow.toISOString(), graphOrgans: elan.contract.graphOrgans ?? {} });
      const deps = await o.deps();
      const res = await withTickBudget(o.wall, () => dec.runListedElan({
        agentId: o.agentId, address: c.address, supervisor: o.supervisor, stateRoot: o.stateRoot, home: o.home, now: tickNow,
        // r1d: the brain's table offers only actions a pick-aware node runs (actions[].node) — any other pick could never run
        spec: elan, kpis: c.kpis, actions: bound.map(a => a.id), ran: walked.runs,
        // A graph observer must never execute or overwrite a pick already handled by a walk node.
        acted: w.acted, pickResults: w.pickResults, picks: queued.filter(p => !Object.hasOwn(actionNodes, p.action)), maxAgeMin, deps, ...(o.post ? { post: o.post } : {}),
      }));
      elanPass = res; picks = res?.picks ?? []; recorded = true;
    } catch (e) { elanPass = { error: e instanceof Error ? e.message : String(e) }; }
  }
  // the walk ran to its end (a failed node is a result, not a crash): the leased picks are settled — a newer pick set the organ
  // pass wrote is kept (settle clears only the lease it took)
  if (lease.at && recorded) pulse.settlePulseElanPicks(o.stateRoot, o.agentId, lease.at);
  return { walked, elanPass, picks };
}
