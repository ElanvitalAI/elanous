// ELAN-SIM-M0 — federation detectors (정본 내부 문서 `ELAN-SIM`). Pure and deterministic: an interaction trace
// {t · from · to · verb · subject} ⊕ the owner's per-tick KPI/actions → alarms. Every threshold comes from
// graphs/policies/elan-sim.yaml (ElanSimDetectorPolicy) — no number lives here.
//   pingpong — the same subject handed back and forth between two actors ≥ min_round_trips (12-11 SPLIT-1 · HAND-04 hold/unhold)
//   silence  — the owner's KPI misses and the owner does nothing for window_ticks ticks in a row (#45493 BRD trigger starvation)
//   runaway  — one actor's actions in one tick > max_actions_per_tick
//   deadlock — A waits on B while B waits on A (a wait cycle among open waits)
import type { ElanSimDetectorPolicy } from './policy.js';

export type AlarmKind = 'pingpong' | 'silence' | 'runaway' | 'deadlock';
export interface TraceRow { readonly t: number; readonly from: string; readonly to: string; readonly verb: string; readonly subject: string }
export interface OwnerTick { readonly t: number; readonly owner: string; readonly breached: boolean | null; readonly actions: number }
export interface Alarm { readonly t: number; readonly alarm: AlarmKind; readonly actors: readonly string[]; readonly subject: string; readonly detail: string }

const byT = <T extends { t: number }>(rows: readonly T[]): T[] => rows.map((r, i) => ({ r, i })).sort((a, b) => a.r.t - b.r.t || a.i - b.i).map(x => x.r);

/** Same subject, one pair of actors handing it to each other on the policy verbs (A→B rows and B→A rows only — a third actor
 *  is its own pair and never erases this one): consecutive rows of one direction fold into one segment; round trips =
 *  floor(segments / 2). One alarm per (subject · pair), at the row that reaches min_round_trips. */
export function detectPingpong(trace: readonly TraceRow[], p: ElanSimDetectorPolicy['pingpong']): Alarm[] {
  const verbs = new Set(p.verbs);
  const rows = byT(trace.filter(r => verbs.has(r.verb) && r.from !== r.to));
  const keys = [...new Set(rows.map(r => `${r.subject}\u0000${[r.from, r.to].sort().join('\u0000')}`))].sort();
  const out: Alarm[] = [];
  for (const key of keys) {
    const [subject, a, b] = key.split('\u0000') as [string, string, string];
    const pair = rows.filter(r => r.subject === subject && ((r.from === a && r.to === b) || (r.from === b && r.to === a)));
    const seg: TraceRow[] = [];
    for (const r of pair) if (seg.at(-1)?.from !== r.from) seg.push(r);
    const need = p.minRoundTrips * 2;
    if (seg.length < need) continue;
    out.push({ t: seg[need - 1]!.t, alarm: 'pingpong', actors: [a, b], subject, detail: `${subject}: ${a} ↔ ${b} 왕복 ${Math.floor(seg.length / 2)}회 ≥ ${p.minRoundTrips} (${pair.map(r => `${r.from} ${r.verb}`).join(' · ')})` });
  }
  return out;
}

/** KPI miss ⊕ zero owner actions for window_ticks ticks in a row → one alarm per run (at the tick the window fills). */
export function detectSilence(ticks: readonly OwnerTick[], p: ElanSimDetectorPolicy['silence']): Alarm[] {
  const out: Alarm[] = [];
  const owners = [...new Set(ticks.map(x => x.owner))].sort();
  for (const o of owners) {
    let run = 0;
    for (const k of byT(ticks.filter(x => x.owner === o))) {
      run = k.breached === true && k.actions === 0 ? run + 1 : 0;
      if (run === p.windowTicks) out.push({ t: k.t, alarm: 'silence', actors: [o], subject: `kpi:${o}`, detail: `${o}: KPI 위반 중 행동 0 이 ${run}틱 연속 ≥ ${p.windowTicks}` });
    }
  }
  return out;
}

/** One actor's rows in one tick above the cap. The owner's actions per tick (from its own ticks) count as that actor's rows. */
export function detectRunaway(trace: readonly TraceRow[], ticks: readonly OwnerTick[], p: ElanSimDetectorPolicy['runaway']): Alarm[] {
  const count = new Map<string, number>();
  for (const r of trace) count.set(`${r.t}\u0000${r.from}`, (count.get(`${r.t}\u0000${r.from}`) ?? 0) + 1);
  for (const k of ticks) count.set(`${k.t}\u0000${k.owner}`, Math.max(count.get(`${k.t}\u0000${k.owner}`) ?? 0, k.actions));
  return [...count.entries()].filter(([, n]) => n > p.maxActionsPerTick).map(([key, n]) => {
    const [t, actor] = key.split('\u0000') as [string, string];
    return { t: Number(t), alarm: 'runaway' as const, actors: [actor], subject: `tick:${t}`, detail: `${actor}: 한 틱 행동 ${n} > ${p.maxActionsPerTick}` };
  }).sort((a, b) => a.t - b.t || a.actors[0]!.localeCompare(b.actors[0]!));
}

/** Open waits (wait_verb rows not yet released by a release_verbs row from the same waiter to the same target) — a cycle at
 *  any tick → one alarm per cycle (the first tick it closes). */
export function detectDeadlock(trace: readonly TraceRow[], p: ElanSimDetectorPolicy['deadlock']): Alarm[] {
  const release = new Set(p.releaseVerbs);
  const open = new Map<string, Set<string>>();
  const seen = new Set<string>();
  const out: Alarm[] = [];
  for (const r of byT(trace)) {
    if (r.verb === p.waitVerb) (open.get(r.from) ?? open.set(r.from, new Set()).get(r.from)!).add(r.to);
    else if (release.has(r.verb)) open.get(r.from)?.delete(r.to);
    else continue;
    // a cycle through r.from: walk the wait edges (deterministic order)
    const path: string[] = [];
    const walk = (a: string): string[] | null => {
      if (path.includes(a)) return path.slice(path.indexOf(a));
      path.push(a);
      for (const b of [...(open.get(a) ?? [])].sort()) { const c = walk(b); if (c) return c; }
      path.pop();
      return null;
    };
    const cycle = walk(r.from);
    if (!cycle) continue;
    const key = [...cycle].sort().join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ t: r.t, alarm: 'deadlock', actors: [...cycle].sort(), subject: r.subject, detail: `${cycle.join(' → ')} → ${cycle[0]} 서로 기다림` });
  }
  return out;
}

/** All four, in (t · alarm · subject) order. */
export function detectAll(trace: readonly TraceRow[], ticks: readonly OwnerTick[], p: ElanSimDetectorPolicy): Alarm[] {
  return [...detectPingpong(trace, p.pingpong), ...detectSilence(ticks, p.silence), ...detectRunaway(trace, ticks, p.runaway), ...detectDeadlock(trace, p.deadlock)]
    .sort((a, b) => a.t - b.t || a.alarm.localeCompare(b.alarm) || a.subject.localeCompare(b.subject));
}
