// LAND-FINISHER-RESOLVE-SPLIT (OP 12-15 02:3x · cell LAND-FINISHER-CONCURRENCY-KNOB) — replay of the 12-15 01:59 · 02:14 KST batches:
// the finisher book already held 3 running pregates and the batch carried 3 more pregates and 3 refreshes whose merge needed the LLM
// capsule. With one shared count every refresh came back «busy finisher 3/3 running». The scene runs the real runFinisher on that
// book with the shipped knobs, then with the capsule knob at 0 (capsules off), and reads the KPI row each batch leaves.
import { setFinisherKnob, FINISHER_RESOLVE_KNOB } from '../../../land-graph/finisher-knob.js';
import { batchKpiOf } from '../../../land-graph/finisher-kpi.js';
import { runFinisher, type FinishBook, type FinishCand, type FinishDeps } from '../../../land-graph/finisher.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

const pr = (n: number): PrInfo => ({ number: n, head: `${n}`.padEnd(40, 'a'), headRef: `sim/${n}`, base: 'main', draft: false, state: 'OPEN',
  title: `sim ${n}`, author: 'sim', files: [`src/f${n}.ts`] });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-FINISHER-RESOLVE-SPLIT',
  title: 'Three running pregates no longer turn the LLM merge capsules away',
  async run(ctx) {
    const now = new Date('2026-12-14T17:14:00Z');
    const at = now.toISOString();
    const book = (): FinishBook => ({ jobs: Object.fromEntries([1, 2, 3].map(n => [`${n}@x`, { pr: n, head: 'x', kind: 'pregate' as const, state: 'running' as const, at, pid: 100 + n }])) });
    const cands: FinishCand[] = [
      ...[11, 12, 13].map(n => ({ pr: pr(n), kind: 'pregate' as const })),
      ...[21, 22, 23].map(n => ({ pr: pr(n), kind: 'refresh' as const })),
    ];
    const capsules: number[] = [];
    const deps: FinishDeps = {
      stateRoot: ctx.universeRoot, now: () => now, alive: () => true, hasReceipt: () => null,
      launchPregate: () => ({ ok: true, pid: 1 }),
      refresh: () => ({ result: 'needs-llm', why: 'src/shared.ts' }),
      launchResolve: p => { capsules.push(p.number); return { ok: true, pid: 2 }; },
    };
    // shipped knobs: pregate cap 3 (full) · capsule cap 3 (its own count)
    const first = runFinisher(book(), cands, deps, true);
    const firstKpi = batchKpiOf(first, at);
    const refreshStates = first.filter(o => o.kind === 'refresh').map(o => o.state);
    const pregateBusy = first.filter(o => o.kind === 'pregate' && o.state === 'busy').length;
    // the capsule knob at 0 (the door clamps into land-finisher.yaml resolve.clamp) → capsules off · the KPI names the cost
    setFinisherKnob(ctx.universeRoot, FINISHER_RESOLVE_KNOB, 0, 'sim: capsules off', now);
    capsules.length = 0;
    const off = runFinisher(book(), cands, deps, true);
    const offKpi = batchKpiOf(off, at);
    const observed = { refreshStates, capsulesLaunched: refreshStates.filter(s => s === 'resolving').length, pregateBusy,
      firstKpi: { done: firstKpi.done, busy: firstKpi.busy, refreshBusy: firstKpi.refreshBusy },
      offCapsules: capsules.length, offKpi: { done: offKpi.done, busy: offKpi.busy, refreshBusy: offKpi.refreshBusy } };
    const expected = { refreshStates: ['resolving', 'resolving', 'resolving'], capsulesLaunched: 3, pregateBusy: 3,
      firstKpi: { done: 3, busy: 3, refreshBusy: 0 }, offCapsules: 0, offKpi: { done: 0, busy: 6, refreshBusy: 3 } };
    ctx.recorder.event('simkit.metric', observed);
    return JSON.stringify(observed) === JSON.stringify(expected) ? { ok: true } : { ok: false, diff: `expected ${JSON.stringify(expected)}, got ${JSON.stringify(observed)}` };
  },
}];
