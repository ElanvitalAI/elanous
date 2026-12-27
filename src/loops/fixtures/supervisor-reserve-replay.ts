// Shared December 11 ledger device for the focused test and SimKit. No live registry or launcher.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  admitLaneLaunch, loadRunTimeoutPolicy, loopAgentReserveGraphs, startRateGate,
  type RunTimeoutPolicy, type SlotHolder,
} from '../trigger-launch.js';
import { loadSweepBudgetMs } from '../../land-graph/auto-cell.js';

interface FixGraph { w: number[]; d: number[]; open?: number; reflex?: boolean; dl?: number }
interface Scene { from: string; to: string; graphs: Record<string, FixGraph> }
export const ledgerPath = join(import.meta.dir, 'supervisor-reserve-reshape-1211.json');
export const readLedger = (path = ledgerPath) => JSON.parse(readFileSync(path, 'utf8')) as { scenes: Record<string, Scene>; oldReserve: string[] };
const TICK_SEC = 120; // 출처: 12-11 02:54–03:38Z the ledger has launches in 24 of 44 minutes — one full pass about every 2 min
export const TICKS = loopAgentReserveGraphs(join(import.meta.dir, '../../..', 'graphs', 'loop-agents'), ['super', 'supervisor']);
export const SHIPPED = loadRunTimeoutPolicy();

/** The pack before this change (origin/main 12-11 16:4x): carve 8 of 12 · start 12 with 4 carved · reflex 7 exempt · 29 members. */
export const oldPack = (graphs: string[]): RunTimeoutPolicy => ({ ...SHIPPED, hqMax: 12,
  reserve: { slots: 8, graphs, lagMin: 20, shedMax: 2, cardTo: 'GUARDIAN', mode: 'carve' },
  // 출처: docs/goals/SUPERVISOR-RESERVE-RESHAPE.contract.yaml (the pre-change pack · counters start at zero · scene literals)
  startRate: { windowSec: 60, max: 12, supervisorMax: 4, shed: { load1PerCore: 3, max: 6 } },
  // 출처: docs/goals/SUPERVISOR-RESERVE-RESHAPE.contract.yaml (the pre-change pack · counters start at zero · scene literals)
  reflex: { max: 7, runTimeoutSec: 240, startRateExempt: true } });

// LAND-TICK-CELL-LINK-SWEEP-BUDGET (#45363 · 12-15): the 12-11 land-graph runs (590–1407 s) were tickLand ⊕ an unbounded post-merge
// cell-link sweep. The sweep now runs in a worker killed at sweep.budget_sec, so a land-graph run is at most tickLand ⊕ that budget —
// the new pack replays land-graph with that bound (the old pack keeps the recorded lengths).
// 출처: graph-trigger-registry.db land-graph launches 12-13 21:08Z → 12-14 00:58Z (tick ⊕ a still-fast sweep, before the judge context grew): 154–314 s
const LAND_TICK_BODY_MAX_SEC = 314;
const LAND_TICK_BOUND_SEC = LAND_TICK_BODY_MAX_SEC + (loadSweepBudgetMs() ?? 0) / 1000; // not-policy: ms to s
export const bounded = (sc: Scene): Scene => {
  const lg = sc.graphs['land-graph'];
  return lg ? { ...sc, graphs: { ...sc.graphs, 'land-graph': { ...lg, d: lg.d.map(x => Math.min(x, LAND_TICK_BOUND_SEC)) } } } : sc;
};

export const declsOf = (sc: Scene) => Object.entries(sc.graphs).map(([graphId, g]) => ({ graphId, ...(g.reflex ? { lane: 'reflex' as const } : {}), ...(g.dl ? { goalDeadlineMin: g.dl } : {}) }));

interface Stat { started: number; capCoalesced: number; deferTicks: number }
/** One scene through the real admission: windows coalesce while waiting (a window covered by the graph's own open run is not a miss). */
export function replay(policy: RunTimeoutPolicy, sc: Scene): { stats: Map<string, Stat>; floorZero: number; maxOpen: number } {
  const reserved = new Set(policy.reserve?.graphs ?? []); const inputs = new Set(policy.reserve?.inputs ?? []);
  const capacity = new Set(policy.startRate?.capacityReserve ?? []); const priority = new Set(policy.startRate?.priorityReserve ?? []);
  const ids = Object.keys(sc.graphs).sort();
  // 출처: docs/goals/SUPERVISOR-RESERVE-RESHAPE.contract.yaml (the pre-change pack · counters start at zero · scene literals)
  const stats = new Map<string, Stat>(ids.map(g => [g, { started: 0, capCoalesced: 0, deferTicks: 0 }]));
  const next = new Map<string, number>(); const pending = new Map<string, number>(); const open = new Map<string, number>();
  const lastEnd = new Map<string, number>(); const last = new Map<string, number>(); const used = new Map<string, number>();
  const starts: { t: number; reserved: boolean; priority: boolean }[] = [];
  const isReflex = (g: string) => !!sc.graphs[g]!.reflex && !!policy.reflex;
  for (const g of ids) { const o = sc.graphs[g]!.open; if (o !== undefined) { open.set(g, o); lastEnd.set(g, o); last.set(g, -1); } }
  // 출처: docs/goals/SUPERVISOR-RESERVE-RESHAPE.contract.yaml (the pre-change pack · counters start at zero · scene literals)
  let floorZero = 0; let maxOpen = 0;
  for (let t = 0; t < (Date.parse(sc.to) - Date.parse(sc.from)) / 1000; t += TICK_SEC) {
    for (const [g, end] of open) if (end <= t) open.delete(g);
    for (const g of ids) {
      const ws = sc.graphs[g]!.w; let i = next.get(g) ?? 0;
      for (; i < ws.length && ws[i]! <= t; i++) {
        const prev = pending.get(g);
        if (prev !== undefined && !open.has(g) && (lastEnd.get(g) ?? -Infinity) <= prev) stats.get(g)!.capCoalesced++;
        pending.set(g, ws[i]!);
      }
      next.set(g, i);
    }
    const order = ids.filter(g => pending.has(g) && !open.has(g)).sort((a, b) => Number(reserved.has(b)) - Number(reserved.has(a))
      || Number(inputs.has(b)) - Number(inputs.has(a)) || (last.get(a) ?? -Infinity) - (last.get(b) ?? -Infinity) || a.localeCompare(b));
    const since = t - policy.startRate!.windowSec;
    const gate = startRateGate(policy.startRate!, { load1: null, ncpu: 18 }, () => starts.filter(s => s.t > since).length,
      () => starts.filter(s => s.t > since && s.reserved).length,
      () => starts.filter(s => s.t > since && s.priority).length);
    let ordinaryStarted = 0;
    for (const g of order) {
      const holders: SlotHolder[] = [...open.keys()].map(h => ({ graphId: h, live: true, lane: isReflex(h) ? 'reflex' : 'think' }));
      const sup = reserved.has(g) && !isReflex(g);
      const cap = !isReflex(g) && capacity.has(g); const pri = !isReflex(g) && priority.has(g);
      const exempt = isReflex(g) && !!policy.reflex!.startRateExempt;
      const ok = (exempt || gate.admit(sup || cap || pri, cap, pri) === null)
        && admitLaneLaunch(policy, g, isReflex(g) ? 'reflex' : 'think', holders, 1).ok;
      if (!ok) { stats.get(g)!.deferTicks++; continue; }
      const k = used.get(g) ?? 0; const d = sc.graphs[g]!.d[k % sc.graphs[g]!.d.length]!; used.set(g, k + 1);
      open.set(g, t + d); lastEnd.set(g, t + d); last.set(g, t); pending.delete(g); stats.get(g)!.started++;
      if (!exempt) { starts.push({ t, reserved: (sup || pri) && !cap, priority: pri }); gate.take(); }
      if (!sup && !isReflex(g)) ordinaryStarted++;
    }
    const think = [...open.keys()].filter(h => !isReflex(h));
    maxOpen = Math.max(maxOpen, think.length);
    const ordinaryWaiting = order.some(g => pending.has(g) && !open.has(g) && !reserved.has(g) && !isReflex(g));
    if (ordinaryWaiting && ordinaryStarted === 0 && !think.some(h => !reserved.has(h))) floorZero++;
  }
  return { stats, floorZero, maxOpen };
}
export const runRate = (stats: Map<string, Stat>, graphs: readonly string[]): number => {
  let s = 0; let m = 0;
  for (const g of graphs) { const x = stats.get(g); if (x) { s += x.started; m += x.capCoalesced; } }
  return s + m ? s / (s + m) : 1;
};
