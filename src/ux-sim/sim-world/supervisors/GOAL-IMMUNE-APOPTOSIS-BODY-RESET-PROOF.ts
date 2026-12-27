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
    id: 'COREFIX-50136',
    title: 'Concurrent leases retain only their own reset outcomes',
    async run(ctx) {
      const { policy, cell } = setup();
      const cells = ['a', 'b', 'direct'].map(id => ({ ...cell, id, host: `host-${id}` }));
      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      const started: string[] = [];
      const adapter = createLiveStemPool({
        policy, universe: 'test', getCells: () => cells,
        runCell: async c => { started.push(c.id); await gate; return { ok: true, output: c.id }; },
        resetStep: async () => {},
      });
      const waitFor = async (n: number) => {
        for (let i = 0; i < 100 && started.length < n; i++) await new Promise(resolve => setTimeout(resolve, 1));
        if (started.length < n) throw new Error(`U1: expected ${n} real launches, observed ${started.length}`);
      };
      let first: ReturnType<typeof adapter.leaseCells> | undefined;
      let second: ReturnType<typeof adapter.leaseCells> | undefined;
      try {
        first = adapter.leaseCells({ ...job('first'), signals: { needs_merge: 3 } });
        await waitFor(1);
        second = adapter.leaseCells({ ...job('second'), signals: { needs_merge: 3 } });
        await waitFor(2);
        const direct = adapter.pool.launch({ ...envelope('direct'), avoidHosts: ['host-a', 'host-b'] });
        await waitFor(3);
        release();
        const [a, b] = await Promise.all([first, second]);
        const ordinary = await adapter.leaseCells({ ...job('ordinary'), signals: { needs_merge: 3 } });
        const ids = (r: typeof a) => r.resets.map(reset => `${reset.cellId}:${reset.outcome}`).sort();
        const failures: string[] = [];
        const check = (part: string, expected: unknown, observed: unknown) => {
          if (JSON.stringify(expected) !== JSON.stringify(observed)) failures.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
        };
        check('C1', ['a:reused'], ids(a));
        check('E1', { concurrent: ['b:reused'], direct: true, ordinary: ['a:reused'] }, { concurrent: ids(b), direct: direct.accepted, ordinary: ids(ordinary) });
        check('U1', { started: ['a', 'b', 'direct'], first: ['a:reused'], second: ['b:reused'] }, { started: started.slice(0, 3), first: ids(a), second: ids(b) });
        if (failures.length) throw new Error(failures.join('\u2028'));
        ctx.recorder.event('immune.reset.attribution', { first: ids(a), second: ids(b), direct: direct.accepted });
        return { ok: true };
      } finally {
        release();
        adapter.pool.cancel('Scene complete');
        await Promise.all([first, second]);
      }
    },
  },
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
