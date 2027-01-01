// GOAL-SHARED-RED-4CCBD70DFAB63D3E12326548-PROOF — Repair shared failure: SimKit executes land/ELAN-HSC-POOL-6-EVENT across five seeds
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCytokineTick, type StemCell } from '../../../kit/elan-stem/index.js';
import { declaredWeaveTargets, defaultWeaveSignalDirs } from '../../../loops/weave-organ-trigger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// source: src/kit/elan-stem/pool-6.sim.test.ts (5 seeds x 2 engines must finish well inside 120_000ms)
const MAX_23_TICK_MS = 10_000;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-SHARED-RED-4CCBD70DFAB63D3E12326548-PROOF',
    title: 'Repair shared failure: SimKit executes land/ELAN-HSC-POOL-6-EVENT across five seeds',
    async run(ctx) {
      let cells: StemCell[] = [{ id: '0', lineage: 'stem', host: 'fleet-0', hostClass: 'fleet', jobs: 0 }];
      let lastDemandMs: number | null = null;
      let zeroSinceMs: number | null = null;
      let serial = 1;

      const tick = async (nowMs: number, demand: number) => {
        const eventId = `proof-demand-${ctx.seed}-${nowMs}`;
        const result = await runCytokineTick({
          root: ctx.universeRoot,
          event: { eventId, dedupeKey: eventId, type: 'cytokine.demand', at: new Date(nowMs).toISOString(), payload: { nowMs, demand } },
          observe: async (input) => {
            const event = input as { nowMs: number; demand: number };
            return { nowMs: event.nowMs, lastDemandMs, zeroSinceMs, signals: { needs_merge: event.demand }, cells: [...cells], hostRoom: 19, budgetRoom: 19 };
          },
          apply: async (plan, last, zeroSince) => {
            lastDemandMs = last;
            zeroSinceMs = zeroSince;
            for (const item of plan.spawn) {
              for (let n = 0; n < item.n; n++) cells.push({ id: String(serial++), lineage: item.lineage, host: `fleet-${serial}`, hostClass: 'fleet', jobs: 0 });
            }
            cells = cells.filter((c) => !plan.shrink.includes(c.id));
          },
        });
        if (result.path.join(',') !== 'observe,judge,gate,apply,done') {
          throw new Error(`unexpected path: ${result.path.join(',')}`);
        }
        return cells.length;
      };

      const t0 = performance.now();
      const initial = cells.length;
      const interval = 3 * 60_000;
      let growth = initial;
      let demand_events = 0;
      for (let n = 1; n <= 20; n++) {
        growth = await tick((n - 1) * interval, n);
        demand_events++;
      }
      const lastDemand = 19 * interval;
      await tick(lastDemand + 1, 0);
      const before_idle = await tick(lastDemand + 30 * 60_000, 0);
      const after_idle = await tick(lastDemand + 30 * 60_000 + 1, 0);
      const elapsedMs = Math.round(performance.now() - t0);

      // Verify cache invalidation on declaredWeaveTargets when a v2 weave is added and removed under ctx.universeRoot
      const tempGraphDir = join(ctx.universeRoot, 'graphs');
      mkdirSync(tempGraphDir, { recursive: true });
      const tempWeave = join(tempGraphDir, 'temp-proof-weave.yaml');
      writeFileSync(tempWeave, [
        'apiVersion: elanous.dev/graph/v2',
        'graph:',
        '  id: temp-proof-weave',
        '  version: 1.0.0',
        'loop:',
        '  trigger:',
        '    events: [ weave:elan-hsc-cytokines.done ]',
        'entry: done',
        'terminal: [ done ]',
        'nodes:',
        '  - { id: done, type: gate, max_visits: 1 }',
        'edges: []',
      ].join('\n'), 'utf8');
      const dirs = defaultWeaveSignalDirs(ctx.universeRoot);
      const afterAdd = declaredWeaveTargets(dirs, 'weave:elan-hsc-cytokines.done').some((t) => t.path === tempWeave);
      rmSync(tempWeave, { force: true });
      const afterRemove = declaredWeaveTargets(dirs, 'weave:elan-hsc-cytokines.done').some((t) => t.path === tempWeave);

      const got = { initial, growth, before_idle, after_idle, demand_events, afterAdd, afterRemove };
      const want = { initial: 1, growth: 20, before_idle: 20, after_idle: 1, demand_events: 20, afterAdd: true, afterRemove: false };
      ctx.recorder.event('simkit.metric', { tasks: 1, completed: 1, hints: 0, calls: 23, timeMs: elapsedMs });
      ctx.recorder.event('hsc-pool-6-event-proof', { got, want, elapsedMs, maxMs: MAX_23_TICK_MS });

      if (JSON.stringify(got) !== JSON.stringify(want)) {
        return simWorldFailure(`want ${JSON.stringify(want)} got ${JSON.stringify(got)}`, 'unexpected pool or cache state');
      }
      if (elapsedMs > MAX_23_TICK_MS) {
        return simWorldFailure(`23 event ticks took ${elapsedMs}ms (> ${MAX_23_TICK_MS}ms)`, 'weave target rescanning too slow');
      }
      return { ok: true };
    },
  },
];
