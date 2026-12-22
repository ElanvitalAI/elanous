import assert from 'node:assert/strict';
import { createLiveStemPool } from '../../../kit/elan-stem/live.js';
import { loadStemPolicy, type StemCell } from '../../../kit/elan-stem/index.js';
import type { SimWorldScenario } from '../types.js';

// Process lifecycle edges (setsid, double-fork, sync-busy, reaper, Windows,
// inherited-fd) are n/a: this changes supervisor reuse admission, not process killing.
const setup = () => {
  const policy = loadStemPolicy();
  const hostClass = policy.hosts.find(h => !policy.refuseHosts.includes(h))!;
  const cell: StemCell = { id: 'synthetic-body', host: 'synthetic-host', hostClass, lineage: 'stem', jobs: 0 };
  return { policy, cell };
};
const job = (input: string) => ({ jobs: [{ recipe: 'smart-merge', input }] });
const envelope = (taskId: string) => ({ taskId, description: taskId, prompt: taskId, payer: null, universe: 'test', shape: 'artifact' as const });

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-IMMUNE-APOPTOSIS-BODY-RESET-PROOF',
    title: 'Treatment body resets before completion and reuses with zero residue',
    async run(ctx) {
      const { policy, cell } = setup();
      const residue = new Set<string>();
      const rows: Record<string, unknown>[] = [];
      const residueAtDelivery: number[] = [];
      let runs = 0;
      const adapter = createLiveStemPool({
        policy, universe: 'test', getCells: () => [cell], onLedger: row => rows.push(row),
        runCell: async () => {
          assert.equal(residue.size, 0, 'a new job must not inherit residue');
          runs++;
          policy.resetOnRelease.forEach(step => residue.add(step));
          return { ok: true, output: 'Treatment complete' };
        },
        resetStep: async (_cell, step) => { residue.delete(step); },
        onNotify: () => { residueAtDelivery.push(residue.size); },
      });
      try {
        for (const input of ['first', 'reuse']) {
          const result = await adapter.leaseCells(job(input));
          assert.deepEqual(result.resets.map(r => r.outcome), ['reused']);
        }
        assert.equal(runs, 2);
        assert.deepEqual(residueAtDelivery, [0, 0]);
        assert.equal(rows.filter(r => r.event === 'elan.stem.reset').length, 2);
        ctx.recorder.event('immune.body.reset', { residue: residue.size, runs, residueAtDelivery });
        return { ok: true };
      } finally { adapter.pool.cancel('Scene complete'); }
    },
  },
  {
    id: 'IMMUNE-APOPTOSIS-BODY-RESET-concurrent',
    title: 'Concurrent launch waits while body cleanup is pending',
    async run(ctx) {
      const { policy, cell } = setup();
      let release!: () => void;
      let entered!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      const resetting = new Promise<void>(resolve => { entered = resolve; });
      let runs = 0;
      const adapter = createLiveStemPool({
        policy, universe: 'test', getCells: () => [cell],
        runCell: async () => { runs++; return { ok: true, output: 'Done' }; },
        resetStep: async () => { entered(); await gate; },
      });
      const first = adapter.leaseCells(job('first'));
      try {
        await resetting;
        const second = adapter.pool.launch(envelope('concurrent'));
        assert(second.accepted);
        assert.equal(second.placement.kind, 'wait');
        assert.equal(runs, 1);
        assert.equal(adapter.pool.snapshot().delivered, 0, 'reset is part of completion');
        release();
        await first;
        assert.equal(runs, 2);
        ctx.recorder.event('immune.body.reset.concurrent', { runs, prematureReuse: 0 });
        return { ok: true };
      } finally { release(); adapter.pool.cancel('Scene complete'); await first; }
    },
  },
  {
    id: 'IMMUNE-APOPTOSIS-BODY-RESET-failure',
    title: 'Failed cleanup quarantines the body even when stale facts report it idle',
    async run(ctx) {
      const { policy, cell } = setup();
      const rows: Record<string, unknown>[] = [];
      let runs = 0;
      const adapter = createLiveStemPool({
        policy, universe: 'test', getCells: () => [cell], onLedger: row => rows.push(row),
        runCell: async () => { runs++; return { ok: true, output: 'Done' }; },
        resetStep: async () => { throw new Error('Synthetic cleanup failure'); },
      });
      try {
        const first = await adapter.leaseCells(job('first'));
        assert.equal(first.resets[0]?.outcome, 'apoptosis');
        const next = await adapter.leaseCells(job('stale-idle'));
        assert.equal(next.plan.differentiate.length, 0);
        const direct = adapter.pool.launch(envelope('direct-stale-idle'));
        assert(direct.accepted);
        assert.equal(direct.placement.kind, 'wait');
        assert.equal(runs, 1);
        assert.equal(rows.filter(r => r.event === 'elan.stem.apoptosis').length, 1);
        ctx.recorder.event('immune.body.reset.failure', { runs, quarantined: 1, reusedDirtyBodies: 0 });
        return { ok: true };
      } finally { adapter.pool.cancel('Scene complete'); }
    },
  },
];
