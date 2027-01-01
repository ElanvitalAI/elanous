// Exercise the shipped goal-flow graph twice against the same synthetic goal.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { goalFlowLedger, liveFlowPorts, runGoalFlow } from '../../../land-graph/goal-flow/live.js';
import type { FlowPorts, FlowRow } from '../../../land-graph/goal-flow/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-GRAPH-CLEANUP-TWICE',
  title: 'Cleaning the same goal twice preserves resources and records identical outcomes',
  async run(ctx) {
    const root = join(ctx.universeRoot, `twice-${ctx.engine}-${ctx.seed}`);
    const conductor = join(root, 'loop-agents', 'fleet-conductor');
    const folder = join(root, 'worktree-g');
    const key = join(conductor, 'keys', 'g.json');
    const lease = join(root, 'nexus', 'cell-writer-leases.jsonl');
    mkdirSync(folder, { recursive: true });
    mkdirSync(join(conductor, 'keys'), { recursive: true });
    mkdirSync(join(root, 'nexus'), { recursive: true });
    writeFileSync(key, 'synthetic-key');
    writeFileSync(lease, 'synthetic-lease\n');
    writeFileSync(join(conductor, 'ledger.json'), JSON.stringify({
      goals: { g: { id: 'g', pr: 7, status: 'done', batch: 'b', worktree: folder, keyFile: key, seat: 'SEAT-1', ship: { branch: 'goal-g' } } },
      batches: { b: { id: 'b', state: 'harvested' } },
    }));
    for (const run of ['first', 'second']) {
      ctx.recorder.event('cleanup-attempt', { run });
      const live = liveFlowPorts(root, root, { pr: 7, wait: true }, run);
      const ports: FlowPorts = { ...live,
        implemented: async () => 7, headOf: async () => 'a'.repeat(40),
        gate: async () => ({ ok: true, evidence: 'pass' }), repair: async () => null,
        seats: async () => {}, landed: async () => ({ ok: true, landed: true, evidence: 'landed' }),
        confirm: async () => ({ ok: true, evidence: 'confirmed' }), now: () => 0, sleep: async () => {},
      };
      const result = await runGoalFlow(ports, false);
      if (!result.green || !result.run.path.includes('cleanup')) return { ok: false, reason: `${run} did not reach cleanup`, diff: JSON.stringify(result.run.path) };
    }
    const rows = readFileSync(goalFlowLedger(root), 'utf8').trim().split('\n').map(line => JSON.parse(line) as FlowRow & { run: string });
    for (const run of ['first', 'second']) {
      const cleanup = rows.filter(row => row.run === run && row.node === 'cleanup');
      const resources = cleanup.map(row => row.resource).sort();
      if (JSON.stringify(resources) !== JSON.stringify(['branch', 'folder', 'key', 'lease', 'seat']) || cleanup.some(row => row.outcome !== 'retained' || row.code !== (row.resource === 'folder' ? 'pr-not-ended' : 'ownership-unavailable') || !row.why?.includes('recheck'))) {
        return { ok: false, reason: `${run} did not record five retained resources with reasons`, diff: JSON.stringify(cleanup) };
      }
    }
    if (!existsSync(folder) || readFileSync(key, 'utf8') !== 'synthetic-key' || readFileSync(lease, 'utf8') !== 'synthetic-lease\n') {
      return { ok: false, reason: 'cleanup changed a retained resource', diff: 'folder, key or lease changed' };
    }
    return { ok: true };
  },
}];
