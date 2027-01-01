import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { goalFlowLedger, liveFlowPorts, runGoalFlow } from '../../../land-graph/goal-flow/live.js';
import type { FlowPorts, FlowRow } from '../../../land-graph/goal-flow/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-GRAPH-CLEANUP-HOST-GONE',
  title: 'A disconnected host leaves a retained receipt with a reason and recheck',
  async run(ctx) {
    for (const state of ['lost', 'unreadable'] as const) {
      const root = join(ctx.universeRoot, `host-gone-${ctx.engine}-${ctx.seed}-${state}`);
      const dir = join(root, 'loop-agents', 'fleet-conductor');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { g: { pr: 7, status: 'done', batch: 'b' } }, batches: { b: { state } } }));
      const live = liveFlowPorts(root, root, { pr: 7, wait: true }, state);
      const ports: FlowPorts = { ...live, implemented: async () => 7, headOf: async () => 'a'.repeat(40),
        gate: async () => ({ ok: true, evidence: 'pass' }), repair: async () => null,
        seats: async () => {}, landed: async () => ({ ok: true, landed: true, evidence: 'landed' }),
        confirm: async () => ({ ok: true, evidence: 'confirmed' }), now: () => 0, sleep: async () => {} };
      const result = await runGoalFlow(ports, false);
      const rows = readFileSync(goalFlowLedger(root), 'utf8').trim().split('\n')
        .map(line => JSON.parse(line) as FlowRow).filter(row => row.node === 'cleanup');
      ctx.recorder.event('cleanup.host-gone', { state, path: result.run.path, rows });
      const expectedWhy = state === 'lost'
        ? 'Not removed: the conductor last marked the batch lost; recheck the conductor and resource ownership before cleanup.'
        : 'Not removed: the conductor last marked the batch unreadable; recheck the conductor and resource ownership before cleanup.';
      if (!result.green || !result.run.path.includes('cleanup') || rows.length !== 5 ||
          JSON.stringify(rows.map(row => row.resource).sort()) !== JSON.stringify(['branch', 'folder', 'key', 'lease', 'seat']) ||
          rows.some(row => row.outcome !== 'retained' || row.code !== 'host-unavailable' || row.why !== expectedWhy)) {
        return simWorldFailure('host-disconnected cleanup receipt missing or misleading', JSON.stringify({ state, path: result.run.path, rows }));
      }
    }
    return { ok: true };
  },
}];
