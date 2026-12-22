// Synthetic host facts at the real fleet-pool placement door. The organ/capsule bridge owns level tagging.
import assert from 'node:assert/strict';
import { createFleetPool, type AttemptContext, type BodyFact, type PoolEvent, type TaskResult } from '../../../worker/fleet-pool.js';
import type { MemoryLevel, RssSample } from '../../../worker/fleet-memory-admit.js';
import type { SimWorldScenario } from '../types.js';

function world() {
  let samples: Partial<Record<MemoryLevel, RssSample>> = {};
  let free: number | undefined = 2000; // Fixture: 1800 MiB admission budget after policy headroom.
  const events: PoolEvent[] = [];
  const runs = new Map<string, { ctx: AttemptContext; finish: (r: TaskResult) => void }>();
  const pool = createFleetPool({ captain: 'fixture-organ', deliver() {}, ports: {
    now: () => 1000, account: () => ({ concurrency: null, factor: 1 }), store: key => key,
    bodies: (): BodyFact[] => [{ id: 'fixture-body', host: 'fixture-host', kind: 'in-process', universe: 'test', online: true,
      ramFreeMb: free, rssByLevel: samples, freeSlots: 100 }],
    event: event => events.push(event),
    run: (env, _body, ctx) => new Promise(finish => { runs.set(env.taskId, { ctx, finish }); }),
  } });
  const launch = (taskId: string, isolationLevel: MemoryLevel) => pool.launch({
    taskId, description: 'Synthetic memory admission', prompt: '', universe: 'test', payer: null, bodies: ['in-process'], isolationLevel,
  });
  return { pool, events, runs, launch, samples: (v: typeof samples) => { samples = v; }, free: (v: typeof free) => { free = v; } };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-SUBAGENT-FLEET-MEMORY-ADMIT-PROOF',
    title: 'Measured per-level RSS refuses admission beyond host policy headroom',
    async run(ctx) {
      const w = world();
      try {
        w.samples({ L0: { rssMb: 200, at: 1000 }, L1: { rssMb: 600, at: 1000 } });
        w.launch('review-1', 'L1'); w.launch('review-2', 'L1'); w.launch('review-3', 'L1');
        const answer = w.launch('watch', 'L0');
        assert.equal(answer.accepted && answer.placement.kind, 'wait');
        assert.equal(w.runs.size, 3);
        const refusal = w.events.find(e => e.taskId === 'watch' && e.kind === 'refused');
        assert.deepEqual(refusal?.memory, { level: 'L0', measuredRssMb: 200, reservedRssMb: 200, budgetMb: 1800, heldMb: 1800, admitted: false });
        assert.equal(w.events.find(e => e.kind === 'placed')?.memory?.measuredRssMb, 600);
        ctx.recorder.event('subagent.memory-admission', { ...refusal });
      } finally { w.pool.cancel('scene complete'); }
      return { ok: true };
    },
  },
  {
    id: 'SUBAGENT-MEMORY-RSS-SPIKE',
    title: 'L2 edge: RSS spike evicts the lowest level first and keeps its reservation until settled',
    async run(ctx) {
      const w = world();
      try {
        w.samples({ L0: { rssMb: 300, at: 1000 }, L1: { rssMb: 300, at: 1000 }, L2b: { rssMb: 600, at: 1000 } });
        w.launch('make', 'L2b'); w.launch('review', 'L1'); w.launch('watch', 'L0');
        w.runs.get('watch')!.ctx.checkpoint('saved', { step: 'observed' });
        w.samples({ L0: { rssMb: 300, at: 1000 }, L1: { rssMb: 300, at: 1000 }, L2b: { rssMb: 1500, at: 1000 } });
        w.pool.tick(); w.pool.tick();
        assert.deepEqual(w.events.filter(e => e.kind === 'memory-evict').map(e => e.taskId), ['watch']);
        assert.equal(w.runs.get('watch')!.ctx.signal.aborted, true);
        assert.equal(w.runs.get('review')!.ctx.signal.aborted, false);
        assert.equal(w.runs.get('make')!.ctx.signal.aborted, false);
        assert.equal(w.pool.snapshot().live, 3); // Abort requested, memory not yet released.
        w.runs.get('watch')!.finish({ ok: false, output: 'aborted' });
        await Promise.resolve();
        assert.equal(w.pool.snapshot().live, 2);
        assert.equal(w.pool.snapshot().queued, 1);
        assert.equal(w.pool.snapshot().redispatched, 1);
        ctx.recorder.event('subagent.memory-spike', { victims: ['watch'], live: 2, queued: 1 });
      } finally { w.pool.cancel('scene complete'); }
      return { ok: true };
    },
  },
  {
    id: 'SUBAGENT-MEMORY-MISSING-MEASUREMENT',
    title: 'L2 edge: missing, stale, invalid RSS uses conservative YAML defaults; unknown capacity fails closed',
    async run(ctx) {
      for (const sample of [undefined, { rssMb: 1, at: -100000 }, { rssMb: NaN, at: 1000 }, { rssMb: 1, at: 2000 }]) {
        const w = world();
        try {
          w.samples(sample ? { L0: sample } : {});
          w.launch('one', 'L0'); w.launch('two', 'L0'); w.launch('three', 'L0');
          assert.equal(w.runs.size, 2);
          const evidence = w.events.find(e => e.kind === 'refused')?.memory;
          assert.equal(evidence?.measuredRssMb, null);
          assert.equal(evidence?.reservedRssMb, 900);
          ctx.recorder.event('subagent.memory-fallback', { ...evidence });
        } finally { w.pool.cancel('scene complete'); }
      }
      const held = world();
      try {
        held.samples({ L0: { rssMb: 1500, at: 1000 } }); held.launch('running', 'L0');
        held.samples({}); held.launch('after-telemetry-gap', 'L0');
        assert.equal(held.runs.size, 1); // Losing telemetry must not release a running reservation.
        assert.equal(held.events.find(e => e.kind === 'refused')?.memory?.heldMb, 1500);
      } finally { held.pool.cancel('scene complete'); }
      const w = world();
      try {
        w.free(undefined); w.launch('unknown-capacity', 'L0');
        assert.equal(w.runs.size, 0); // Empty-pool liveness must not bypass the refusal.
        assert.equal(w.events.find(e => e.kind === 'refused')?.memory?.budgetMb, 0);
      } finally { w.pool.cancel('scene complete'); }
      return { ok: true };
    },
  },
];
