import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type TickPhases } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export async function runFinisherTicks(root: string) {
  const org = join(root, 'federation.yaml');
  writeFileSync(org, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
  const trigger = readGraphFile(new URL('../../../../graphs/triggers/land-graph.yaml', import.meta.url).pathname).loop.trigger.condition;
  if (trigger.on_max_wait !== 'fire') throw new Error('Missing fallback land tick');
  const prs: PrInfo[] = Array.from({ length: 254 }, (_, i) => ({
    number: 70001 + i, head: String(70001 + i).padStart(40, 'b'), base: 'main', draft: true,
    state: 'OPEN', title: 'Draft', author: 'HAND-1', files: [],
  }));
  const cells = prs.map(p => ({ id: 'LAND-REPAIR-' + p.number, status: 'yellow', evidence: '' }));
  let clock = Date.parse('2026-12-10T05:00:00Z');
  const done: string[] = [];
  const reads: number[] = [];
  const ticks: { at: number; phases: TickPhases; reads: number[]; done: string[] }[] = [];
  const deps: LandDeps = {
    stateRoot: root, org: { path: org }, mode: 'live', synthetic: false, slots: 0,
    now: () => new Date(clock), clock: () => clock,
    // #70001 merges externally after the first snapshot. Only the next tick can see it.
    listPrs: async () => prs.slice(ticks.length ? 1 : 0, 239),
    prNow: async n => {
      reads.push(n);
      clock += 20_000;
      return { ...prs[n - 70001]!, state: n === 70001 ? 'MERGED' : 'CLOSED' };
    },
    receipt: () => null, olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
    land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {},
    stageSignal: () => { if (!ticks.length) clock += 20_000; },
    earlyIntegrate: () => { if (!ticks.length) clock += 30_000; return []; },
    finisher: { alive: () => false, launchPregate: () => ({ ok: false }), refresh: () => ({ result: 'busy' }) },
    repairCell: {
      policy: () => ({ perTickMax: 1, cell: { idPrefix: 'LAND-REPAIR-', priority: 'P0', dispatchKind: 'code', owner: 'TC' }, classes: {} }),
      board: () => { if (!ticks.length) clock += 30_000; return { version: '0.4.11', ids: new Set() }; },
      add: () => {},
    },
    stageSmartMergeSignal: () => { clock += 100; },
    repairReconcile: {
      board: () => ({ version: '0.4.11', items: cells.filter(c => !done.includes(c.id)) }),
      markDone: (_version, id) => { done.push(id); },
    },
  };
  for (let i = 0; i < 3; i++) {
    const result = await tickLand(deps);
    if (result.error) throw new Error(result.error);
    const { at, phases } = JSON.parse(readFileSync(join(root, 'land-graph/last-tick.json'), 'utf8')) as { at: string; phases: TickPhases };
    ticks.push({ at: Date.parse(at), phases, reads: reads.splice(0), done: done.slice() });
    // Worst case with no wake-up bell, measured from completion.
    clock += trigger.max_wait_min * 60_000;
  }
  return ticks;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-TICK-FINISHER-BUDGET',
  title: 'Land finisher shares its budget across repair reconciliation and reports each step',
  async run(ctx) {
    const ticks = await runFinisherTicks(ctx.universeRoot);
    ctx.recorder.event('land-ticks', { ticks });
    for (const [i, tick] of ticks.entries()) {
      const interval = i ? tick.at - ticks[i - 1]!.at : 0;
      ctx.recorder.event('simkit.metric', { offListReads: tick.reads.length });
      if (!(tick.phases.finisherMs <= 300_000 && (!i || (interval > 0 && interval <= 1_200_000))
        && tick.phases.reconcileReads === [8, 8, 0][i] && tick.reads.length === [8, 8, 0][i]
        && tick.done.join() === (i ? 'LAND-REPAIR-70001' : ''))) return simWorldFailure(JSON.stringify(tick));
    }
    return { ok: true };
  },
}];
