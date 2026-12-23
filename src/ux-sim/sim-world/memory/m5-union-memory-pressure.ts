// M5-UNION-MEMORY-PRESSURE — Single-machine union under memory pressure
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { unionMemberStart } from '../../../kit/elan-organ/union-members.js';
import type { LiveElanEnd, LiveElanRequest } from '../../../kit/elan-organ/live.js';
import {
  createFleetPool,
  type AttemptContext,
  type BodyFact,
  type PoolEvent,
  type PoolNotification,
  type TaskResult,
} from '../../../worker/fleet-pool.js';
import type { MemoryLevel, RssSample } from '../../../worker/fleet-memory-admit.js';
import type { SimWorldScenario } from '../types.js';

function makeRequest(organ: string, unitId: string, role: string, seed: number): LiveElanRequest {
  return {
    organ,
    lease: `${organ}:${unitId}:s${seed}`,
    role,
    template: 'default',
    brain: {
      declared: null,
      grade: null,
      route: 'synthetic',
      family: 'codex',
      channel: 'native',
      model: 'synthetic',
      skipped: [],
    },
    goal: `Single-machine union ${role} unit ${unitId}`,
    lane: `lane-${unitId}`,
    units: [{ id: unitId, goal: `Complete ${unitId}`, role }],
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'M5-UNION-MEMORY-PRESSURE',
    title: 'Single-machine union under memory pressure',
    async run(ctx) {
      const now = 10_000 + ctx.seed * 100;
      const host = 'single-machine';

      // Part 1: Real unionMemberStart on a single machine under memory headroom pressure.
      const records: Record<string, unknown>[] = [];
      const openCalls: string[] = [];
      const waiters = new Map<string, (end: LiveElanEnd) => void>();
      const samples: Partial<Record<MemoryLevel, RssSample>> = {
        L0: { rssMb: 300, at: now },
        L1: { rssMb: 600, at: now },
        L2b: { rssMb: 600, at: now },
      };
      const bodies: BodyFact[] = [{
        id: 'single-in-process',
        host,
        kind: 'in-process',
        universe: 'test',
        online: true,
        ramFreeMb: 2000, // 1800 MiB budget after 10% headroom
        rssByLevel: samples,
        freeSlots: 16,
      }];
      const levels = new Map<string, MemoryLevel>([
        ['u-make', 'L2b'],
        ['u-review', 'L1'],
        ['u-research', 'L1'],
        ['u-watch', 'L0'],
      ]);
      const start = unionMemberStart({
        world: {
          bodies: () => bodies,
          account: () => ({ concurrency: null, factor: 1 }),
          store: (key) => join(ctx.universeRoot, key),
          now: () => now,
        },
        admit: (req) => ({
          universe: 'test',
          payer: null,
          bodies: ['in-process'],
          isolationLevel: levels.get(req.units[0]!.id) ?? 'L0',
        }),
        open: async (req) => {
          const unitId = req.units[0]!.id;
          openCalls.push(unitId);
          return {
            elan: `elan-${unitId}`,
            done: new Promise<LiveElanEnd>((resolve) => {
              waiters.set(unitId, resolve);
            }),
          };
        },
        record: (row) => {
          records.push(row);
          ctx.recorder.event(String(row.kind), row);
        },
      });

      const makePromise = start(makeRequest('union-mem', 'u-make', 'make', ctx.seed));
      const reviewPromise = start(makeRequest('union-mem', 'u-review', 'review', ctx.seed));
      const researchPromise = start(makeRequest('union-mem', 'u-research', 'research', ctx.seed));
      const watchPromise = start(makeRequest('union-mem', 'u-watch', 'watch', ctx.seed));

      await new Promise((r) => setTimeout(r, 10));
      // 600 + 600 + 600 = 1800 MiB fills headroom; u-watch (L0, 300 MiB) must wait.
      assert.deepEqual(openCalls, ['u-make', 'u-review', 'u-research']);
      const refused = records.find(
        (r) => r.kind === 'union.member.refused' && r.reason === 'subagent memory headroom',
      );
      assert.ok(refused, 'Expected subagent memory headroom refusal for 4th union member');
      assert.equal((refused.memory as { admitted: boolean }).admitted, false);

      // Finish u-research (frees 600 MiB) -> u-watch is admitted and completes on the same single machine.
      waiters.get('u-research')!({ verdict: 'done', reason: 'research ok', artifacts: [] });
      await new Promise((r) => setTimeout(r, 10));
      assert.ok(openCalls.includes('u-watch'), 'Queued union member must start once headroom frees');
      waiters.get('u-make')!({ verdict: 'done', reason: 'make ok', artifacts: [] });
      waiters.get('u-review')!({ verdict: 'done', reason: 'review ok', artifacts: [] });
      waiters.get('u-watch')!({ verdict: 'done', reason: 'watch ok', artifacts: [] });

      const opened = await Promise.all([makePromise, reviewPromise, researchPromise, watchPromise]);
      for (const h of opened) {
        assert.ok(!('refused' in h), `Expected opened handle, got refusal: ${JSON.stringify(h)}`);
        assert.equal(h.host, host);
        const end = await h.done;
        assert.equal(end.verdict, 'done');
      }
      const receipts = records.filter((r) => r.kind === 'union.member.receipt');
      assert.equal(receipts.length, 4);
      assert.ok(receipts.every((r) => r.ok === true && r.ranOn === host));

      // Part 2: RSS spike on the single machine evicts lowest isolation level (L0) first,
      // keeps reservation until settled, and re-dispatches to completion once headroom recovers.
      let spikeSamples: Partial<Record<MemoryLevel, RssSample>> = {
        L0: { rssMb: 300, at: now },
        L1: { rssMb: 300, at: now },
        L2b: { rssMb: 600, at: now },
      };
      const poolEvents: PoolEvent[] = [];
      const delivered: PoolNotification[] = [];
      const runs = new Map<string, { ctx: AttemptContext; finish: (r: TaskResult) => void }>();
      let tickNow = now;
      const pool = createFleetPool({
        captain: 'union-mem-spike',
        deliver: (note) => delivered.push(note),
        ports: {
          now: () => tickNow,
          account: () => ({ concurrency: null, factor: 1 }),
          store: (key) => key,
          bodies: (): BodyFact[] => [{
            id: 'single-in-process',
            host,
            kind: 'in-process',
            universe: 'test',
            online: true,
            ramFreeMb: 2000,
            rssByLevel: spikeSamples,
            freeSlots: 16,
          }],
          event: (e) => poolEvents.push(e),
          run: (env, _body, attemptCtx) => new Promise((finish) => {
            runs.set(env.taskId, { ctx: attemptCtx, finish });
          }),
        },
      });
      try {
        const launch = (taskId: string, isolationLevel: MemoryLevel) => pool.launch({
          taskId,
          description: 'Single-machine union memory spike',
          prompt: '',
          universe: 'test',
          payer: null,
          bodies: ['in-process'],
          isolationLevel,
        });
        assert.equal(launch('make', 'L2b').accepted, true);
        assert.equal(launch('review', 'L1').accepted, true);
        assert.equal(launch('watch', 'L0').accepted, true);

        // Spike L2b RSS to 1500 MiB (total held = 2400 > 1800 budget).
        spikeSamples = {
          L0: { rssMb: 300, at: tickNow },
          L1: { rssMb: 300, at: tickNow },
          L2b: { rssMb: 1500, at: tickNow },
        };
        pool.tick();
        assert.deepEqual(poolEvents.filter((e) => e.kind === 'memory-evict').map((e) => e.taskId), ['watch']);
        assert.equal(runs.get('watch')!.ctx.signal.aborted, true);
        assert.equal(runs.get('review')!.ctx.signal.aborted, false);
        assert.equal(runs.get('make')!.ctx.signal.aborted, false);

        // Settle aborted watch; it re-queues and waits until L2b finishes.
        runs.get('watch')!.finish({ ok: false, output: 'aborted' });
        await Promise.resolve();
        assert.equal(pool.snapshot().live, 2);
        assert.equal(pool.snapshot().queued, 1);

        // Complete make (frees 1500 MiB) and advance 1 tick so watch re-launches on the single machine.
        runs.get('make')!.finish({ ok: true, output: 'make done' });
        runs.get('review')!.finish({ ok: true, output: 'review done' });
        await Promise.resolve();
        tickNow += 60_000;
        pool.tick();
        assert.equal(pool.snapshot().live, 1);
        runs.get('watch')!.finish({ ok: true, output: 'watch done' });
        await Promise.resolve();

        assert.equal(delivered.length, 3);
        assert.ok(delivered.every((n) => n.ok && n.ranOn === host));
        ctx.recorder.event('union.memory-pressure', {
          host,
          seed: ctx.seed,
          admittedReceipts: receipts.length,
          evicted: ['watch'],
          delivered: delivered.length,
        });
      } finally {
        pool.cancel('scene complete');
      }
      return { ok: true };
    },
  },
];
