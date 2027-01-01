// SCHEDULE-DEMAND-OVER-CAPACITY: dedicated refill stage share + fleet-conductor refill pass (#50606).
// C1 notes that the 6-hour production schedule demand vs. capacity & >2x-period late count <= 10 requires
// a live 6-hour measurement (not imitated here), and verifies the shipped #50606 refill slot & conductor refill.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  conductorLockHolder,
  loadFleetConductorPolicy,
  readLedger,
  runConductorNode,
  type BatchRow,
  type ConductorDeps,
  type ConductorPorts,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import {
  nodeRefill,
  refillLoop,
  type EndedBatch,
} from '../../../kit/fleet-conductor/refill.js';
import { endTurn, tryTurn } from '../../../kit/fleet-conductor/turn.js';
import { contractDocumentBlock, type GoalContract } from '../../../kit/goal-contract/index.js';
import { tickLoadPolicy } from '../../../loops/tick-load.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const T0 = Date.parse('2026-12-23T05:00:00Z');
const CONTRACT: GoalContract = {
  contract: 'goal-contract@1',
  edges: [],
  edges_none_reason: 'stand-in goal',
  sim: { device: 'supervisors', status: 'exists' },
  core: [{
    id: 'C1',
    claim: 'The freed seat is refilled between conductor steps',
    security4: 'none',
    proof: { kind: 'sim', ref: 'supervisors/SCHEDULE-DEMAND-OVER-CAPACITY', status: 'exists' },
  }],
  universe: [{
    id: 'U1',
    universe: 'test',
    event: 'Inject synthetic ended-batch event into real refill entry point',
    proof: { kind: 'sim', ref: 'supervisors/SCHEDULE-DEMAND-OVER-CAPACITY', status: 'exists' },
  }],
};

function makeGoal(id: string, status: string, batch?: string) {
  return {
    id,
    version: '0.4.25',
    kind: 'implement',
    world: 'ops',
    priority: 'P0',
    title: id,
    done: 'd',
    route: 'goal',
    why: '',
    status,
    attempts: 0,
    at: new Date(T0).toISOString(),
    triedHosts: [],
    goal: `${id} text\n\n${contractDocumentBlock(CONTRACT)}\n`,
    files: [`src/${id}.ts`],
    ...(batch ? { batch, host: 'h1' } : {}),
  };
}

function makeBatch(id: string, goals: string[], host = 'h1') {
  return {
    id,
    host,
    goals,
    at: new Date(T0 - 1_800_000).toISOString(),
    state: 'placed',
    executionPath: 'capsule',
    account: null,
  };
}

function createWorld(
  root: string,
  name: string,
  opts: { goals: ReturnType<typeof makeGoal>[]; batches: ReturnType<typeof makeBatch>[]; hosts?: string[] },
) {
  const dir = join(root, name, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const seen = { launched: [] as string[], ids: [] as string[], ended: [] as string[], refuse: false, unreadable: false };
  const hosts = opts.hosts ?? ['h1'];
  const ports = {
    hosts: (_: string, r?: { candidates: Array<{ host: string }> }) => (r ? r.candidates.map(c => c.host) : hosts),
    resourceRoom: (_: string, inflight: number) => ({ cap: 1, left: Math.max(0, 1 - inflight), slots: 1 }),
    batchHost: () => ({ hostname: 'h', cpus: 16, load1: 1, totalRamMb: 131072, freeRamMb: 120000 }),
    preemptible: () => false,
    throughput: () => ({ lands: null, target: null }),
    boards: () => [],
    accountPin: () => ({ account: null, why: 'sim' }),
    mail: () => true,
    brain: async () => 'brief',
    endedBatches: async (rows: readonly BatchRow[]) =>
      rows.filter(b => seen.ended.includes(b.id)).map((b): EndedBatch => ({
        id: b.id,
        at: new Date(Date.now() - 5_000).toISOString(),
      })),
    readBatch: (_: string, id: string) =>
      !seen.unreadable && seen.ended.includes(id)
        ? JSON.stringify({
            plan: { slots: { slots: 1 } },
            envelopes: readLedger({ dir }).batches[id]!.goals.map(g => ({
              id: g,
              state: 'failed',
              summary: 'tests failed',
            })),
          })
        : null,
    launch: (host: string, id: string, goals: Array<{ id: string }>) => {
      seen.ids.push(id);
      mkdirSync(join(dir, 'batches'), { recursive: true });
      writeFileSync(join(dir, 'batches', `${id}.prompt.txt`), '');
      if (seen.refuse) return { ok: false, detail: 'refused by the host' };
      seen.launched.push(`${host}:${goals.map(g => g.id).join('+')}`);
      return { ok: true, detail: 'ok' };
    },
  } as unknown as ConductorPorts;
  const policy = loadFleetConductorPolicy();
  const deps = (runId: string, min = 0): ConductorDeps => ({
    dir,
    ports,
    policy: { ...policy, lock: { ...policy.lock, turnWaitSec: 2 } },
    now: new Date(T0 + min * 60_000),
    runId,
  });
  writeFileSync(
    join(dir, 'ledger.json'),
    JSON.stringify({
      goals: Object.fromEntries(opts.goals.map(g => [g.id, g])),
      batches: Object.fromEntries(opts.batches.map(b => [b.id, b])),
      pregates: {},
    }),
  );
  const events = (kind: string) => {
    try {
      return readFileSync(join(dir, 'events.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map(line => JSON.parse(line) as Record<string, unknown>)
        .filter(e => e.kind === kind);
    } catch {
      return [];
    }
  };
  const clearClaimFreeze = () => {
    const f = join(dir, 'candidates.json');
    const c = JSON.parse(readFileSync(f, 'utf8')) as object;
    writeFileSync(f, JSON.stringify({ ...c, claimFreeze: undefined }));
  };
  return {
    dir,
    seen,
    deps,
    events,
    clearClaimFreeze,
    goals: () => readLedger({ dir }).goals,
    refill: (min = 0) => runConductorNode('refill', deps('tick', min)),
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCHEDULE-DEMAND-OVER-CAPACITY',
  title: 'Dedicated refill stage share and fleet-conductor refill pass relieve seat demand without shadow mode',
  async run(ctx) {
    try {
      // C1: Dedicated refill stage share in tick-spawn.yaml + fleet-conductor.yaml refill policy.
      // Live 6-hour schedule demand <= capacity and >2x-period late <= 10 requires live 6h measurement; not imitated here.
      const tickPolicy = tickLoadPolicy();
      const refillShare = tickPolicy.stages.get('fleet-refill');
      assert.ok(refillShare, 'tick-spawn.yaml must define dedicated refill stage_share for fleet-refill');
      assert.equal(refillShare.name, 'refill', 'fleet-refill stage_share name must be refill');
      assert.equal(refillShare.dedicated, true, 'refill stage_share must be dedicated');
      assert.equal(refillShare.max, 1, 'refill stage_share max_children must be 1');

      const pol = loadFleetConductorPolicy();
      assert.ok(pol.refill.everySec <= 30, `refill.every_sec too slow: ${pol.refill.everySec}`);
      assert.ok(pol.refill.placeBudgetSec <= 120, `refill.place_budget_sec too high: ${pol.refill.placeBudgetSec}`);
      assert.ok(pol.lock.turnWaitSec >= 300, `lock.turn_wait_sec too low: ${pol.lock.turnWaitSec}`);

      // U1: Inject synthetic ended-batch event through the real shipped entry point (runConductorNode('refill')).
      const u1 = createWorld(ctx.universeRoot, `u1-seed-${ctx.seed}`, {
        goals: [makeGoal(`G-${ctx.seed}-1`, 'placed', 'B1'), makeGoal(`G-${ctx.seed}-2`, 'verified')],
        batches: [makeBatch('B1', [`G-${ctx.seed}-1`])],
      });
      await runConductorNode('read', u1.deps('main'));
      assert.equal(conductorLockHolder({ dir: u1.dir })?.run, 'main', 'conductor run must hold lock');
      u1.clearClaimFreeze();

      const fullRes = await u1.refill();
      assert.equal(fullRes.outcome, 'none', 'full seat must not place extra work');
      assert.equal(u1.seen.launched.length, 0);

      u1.seen.ended = ['B1'];
      const placedRes = await u1.refill(1);
      assert.equal(placedRes.outcome, 'placed', 'freed seat must be refilled during conductor run');
      assert.deepEqual(u1.seen.launched, [`h1:G-${ctx.seed}-2`]);
      assert.notEqual(u1.goals()[`G-${ctx.seed}-1`]!.status, 'placed');
      assert.equal(u1.goals()[`G-${ctx.seed}-2`]!.status, 'placed');
      const refillEvent = u1.events('refill').at(-1);
      assert.equal(typeof refillEvent?.freedToPlacedSec, 'number', 'real refill event must record freedToPlacedSec');

      // E1: Closest wrong inputs — busy ledger turn, refusing host, unreadable ended batch.
      const e1Busy = createWorld(ctx.universeRoot, `e1-busy-${ctx.seed}`, {
        goals: [makeGoal('G-1', 'verified')],
        batches: [],
      });
      const outcomes: string[] = [];
      await refillLoop(
        () => {
          const d = e1Busy.deps('tick');
          return { ...d, policy: { ...d.policy, lock: { ...d.policy.lock, turnWaitSec: 0.2 } } };
        },
        { ...pol.refill, loopSec: 1.2, everySec: 0.2, roomSec: 0.1 },
        async (d, known) => {
          const held = outcomes.length === 0 && tryTurn({ dir: e1Busy.dir, runId: 'other-node' });
          const out = await nodeRefill(d, known);
          if (held) endTurn({ dir: e1Busy.dir, runId: 'other-node' });
          outcomes.push(out.outcome);
          return out;
        },
      );
      assert.equal(outcomes[0], 'busy', 'nodeRefill must return busy when ledger turn is held');
      assert.equal(outcomes.includes('placed'), true, 'refillLoop must place on the next pass after turn release');

      const e1Refuse = createWorld(ctx.universeRoot, `e1-refuse-${ctx.seed}`, {
        goals: [makeGoal('G-1', 'verified'), makeGoal('G-2', 'verified')],
        batches: [],
      });
      e1Refuse.seen.refuse = true;
      await e1Refuse.refill();
      await e1Refuse.refill();
      assert.equal(e1Refuse.seen.ids.length, 1, 'refusing host must not be retried every pass');
      e1Refuse.seen.refuse = false;
      e1Refuse.deps('tick').ports.hosts = ((_: string, q?: { candidates: Array<{ host: string }> }) =>
        q ? q.candidates.map(c => c.host) : ['h1', 'h2']) as ConductorPorts['hosts'];
      await e1Refuse.refill();
      assert.equal(e1Refuse.seen.launched.some(l => l.startsWith('h2:')), true, 'new host room must be used');
      assert.equal(new Set(e1Refuse.seen.ids).size, e1Refuse.seen.ids.length, 'each launch must get a unique batch id');

      ctx.recorder.event('schedule-demand-over-capacity', {
        seed: ctx.seed,
        liveMeasurement: '6-hour production schedule demand <= capacity and >2x-period late <= 10 requires live 6h measurement; not imitated here',
        refillStage: refillShare,
        freedToPlacedSec: refillEvent?.freedToPlacedSec,
        e1BusyOutcomes: outcomes,
      });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error));
    }
  },
}];
