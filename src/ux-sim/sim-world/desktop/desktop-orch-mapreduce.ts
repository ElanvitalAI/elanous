// Done-when: On a simulated single 16 GB desktop, a 420 MB shell/els/eln sample passes the desktop resident budget.
// Done-when: The graph runner maps three tasks locally and reduces their answers in input order.
// Done-when: A failed shard leads the graph to fallback instead of reporting a complete result.
// This scene tests the graph unit and memory classifier, not a wired desktop UI or measured process RSS.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { classifyResidentSample, parseDesktopMemBudgetPolicy } from '../../../../apps/desktop/src/memory-budget.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { createMapReduceMapHandler, mapReduceDecideHandler } from '../../../graph-runner/map-reduce-handlers.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-ORCH-MAPREDUCE',
  title: 'Desktop graph map-reduce on a simulated single 16 GB machine',
  async run(ctx) {
    const sample = { electronShellMb: 250, elsMb: 20, elnMb: 150, measuredAt: '2026-12-03T00:00:00Z' };
    const policy = parseDesktopMemBudgetPolicy(readFileSync('graphs/policies/desktop-mem-budget.yaml', 'utf8'));
    const memory = classifyResidentSample(sample, policy);
    ctx.recorder.event('desktop-memory', { machine: 'single 16 GB', sample, verdict: memory });
    if (memory.ok !== true || memory.residentMb !== 420) return { ok: false, reason: 'desktop memory budget', diff: `expected 420 MB and pass; got ${JSON.stringify(memory)}` };

    const launches: string[] = [];
    const fake = (fail: boolean) => ({
      localCeiling: 2,
      hosts: () => [],
      runLocal: async (e: { taskId: string; prompt: string }) => {
        launches.push(e.taskId);
        return { ok: !(fail && e.taskId.startsWith('s2#')), output: e.prompt };
      },
      runRemote: async () => { throw new Error('single machine cannot run remote shards'); },
    });
    const run = (fail: boolean, root: string) => runGraph('graphs/units/map-reduce.yaml', {
      input: { split: { items: ['alpha', 'beta', 'gamma'] }, run: { kind: 'agent', prompt: 'result {shard}' }, reduce: 'concat' },
      quiet: true, deps: { root, inProcessHandlers: { 'map-reduce-map': createMapReduceMapHandler(() => fake(fail)), 'map-reduce-decide': mapReduceDecideHandler } },
    });
    const good = await run(false, join(ctx.universeRoot, 'good'));
    ctx.recorder.event('desktop-map', { path: good.path, nodes: good.nodes, launches: [...launches] });
    const mapNode = good.nodes[0];
    const mapOutput = typeof mapNode?.output === 'string' ? JSON.parse(mapNode.output) : mapNode?.output;
    const reduced = (mapOutput as { result?: { reduce?: { output?: unknown } } } | undefined)?.result?.reduce?.output;
    if (JSON.stringify(good.path) !== JSON.stringify(['map', 'decide', 'pass']) || JSON.stringify(reduced) !== JSON.stringify(['result alpha', 'result beta', 'result gamma'])) {
      return { ok: false, reason: 'local map and ordered reduce', diff: `expected map/decide/pass and ordered results; got ${JSON.stringify({ path: good.path, reduced })}` };
    }
    const bad = await run(true, join(ctx.universeRoot, 'bad'));
    ctx.recorder.event('desktop-failure', { path: bad.path, nodes: bad.nodes });
    if (JSON.stringify(bad.path) !== JSON.stringify(['map', 'decide', 'fallback'])) return { ok: false, reason: 'failed shard fallback', diff: `expected map/decide/fallback; got ${JSON.stringify(bad.path)}` };
    return { ok: true };
  },
}];
