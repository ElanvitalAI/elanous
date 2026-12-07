// CHAIN-CUT-UX-SIM-WORLD-R2-1 — measure the existing graph, not a simulated import graph.
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAIN-CUT-WORLD-BASELINE',
  title: 'Baseline evidence identifies the world SCC backedge',
  async run(ctx) {
    for (const [file, edge] of [
      ['src/ux-sim/world.ts', 'TSC_WHY_EDGE src/ux-sim/world.ts → src/ux-sim/real-target-sandbox.ts'],
      ['src/ux-sim/real-target-sandbox.ts', 'TSC_WHY_EDGE src/ux-sim/real-target-sandbox.ts → src/ux-sim/world.ts'],
    ] as const) {
      const output = execFileSync(process.execPath, ['scripts/land/tsc-radius.ts', 'graph', '--why', file], { cwd: root, encoding: 'utf8' });
      const graph = output.split('\n').find((line) => line.startsWith('TSC_GRAPH '));
      const why = output.split('\n').find((line) => line.startsWith(`TSC_WHY ${file} `));
      const observed = output.split('\n').find((line) => line.startsWith(`${edge} `));
      ctx.recorder.event('chain-cut.graph', { file, graph: graph ?? null, why: why ?? null, edge: observed ?? null });
      if (!graph || !why?.includes('inLargestScc=true') || !observed?.includes('inLargestScc=true')) {
        return { ok: false, reason: 'missing-scc-edge', diff: `missing SCC edge: ${edge}` };
      }
    }
    return { ok: true };
  },
}];
