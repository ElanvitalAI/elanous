import assert from 'node:assert/strict';
import { createFleetPool, type AttemptContext, type BodyFact, type BodyKind, type PoolEvent, type TaskResult } from '../../../worker/fleet-pool.js';
import type { SimWorldScenario } from '../types.js';

function fixture(kind: BodyKind) {
  let free = 2000;
  const events: PoolEvent[] = [];
  const runs = new Map<string, AttemptContext>();
  const pool = createFleetPool({ captain: 'repair-fixture', deliver() {}, ports: {
    now: () => 1000, account: () => ({ concurrency: null, factor: 1 }), store: key => key,
    bodies: (): BodyFact[] => [{ id: 'body', host: 'host', kind, universe: 'test', online: true, freeSlots: 10,
      ...(kind === 'hetero-cli' ? { cli: 'codex' as const, payer: 'codex' } : {}),
      ramFreeMb: free, rssByLevel: { L1: { rssMb: 600, at: 1000 } } }],
    event: e => events.push(e),
    run: (env, _body, ctx) => new Promise<TaskResult>(() => { runs.set(env.taskId, ctx); }),
  } });
  const launch = (taskId: string) => {
    const answer = pool.launch({ taskId, description: 'measured subagent', prompt: '', payer: null,
      universe: 'test', bodies: [kind], isolationLevel: 'L1' });
    assert.equal(answer.accepted, true);
    if (!answer.accepted) throw new Error((answer as { reason: string }).reason);
    return answer;
  };
  return { pool, launch, events, runs, free: (n: number) => { free = n; } };
}

export function alternativeBody() {
  const w = fixture('child-harness');
  try {
    assert.equal(w.launch('one').placement.kind, 'run');
    assert.equal(w.launch('two').placement.kind, 'run');
    assert.equal(w.launch('three').placement.kind, 'run');
    const fourth = w.launch('four');
    assert.equal(fourth.placement.kind, 'wait', 'child-harness must refuse over host headroom');
    assert.equal(w.runs.size, 3);
    assert.equal(w.events.find(e => e.kind === 'refused' && e.taskId === 'four')?.memory?.heldMb, 1800);
  } finally { w.pool.cancel('done'); }
  const cli = fixture('hetero-cli');
  try {
    cli.free(500);
    assert.equal(cli.launch('low-memory').placement.kind, 'wait');
    assert.equal(cli.runs.size, 0);
    assert.equal(cli.events.find(e => e.kind === 'refused' && e.taskId === 'low-memory')?.memory?.budgetMb, 450);
  } finally { cli.pool.cancel('done'); }
}

export function fallingFree() {
  const w = fixture('in-process');
  try {
    assert.equal(w.launch('one').placement.kind, 'run');
    w.free(1400); // first 600 MiB is now reflected in the host free reading
    assert.equal(w.launch('two').placement.kind, 'run', 'reflected RSS must not be charged twice');
    w.free(800); // both running reservations are reflected
    w.pool.tick();
    assert.deepEqual(w.events.filter(e => e.kind === 'memory-evict'), [], 'normal RSS must not trigger eviction');
    assert.equal(w.runs.size, 2);
  } finally { w.pool.cancel('done'); }
  const launch = fixture('in-process');
  try {
    assert.equal(launch.launch('one').placement.kind, 'run');
    launch.free(1400);
    assert.equal(launch.launch('two').placement.kind, 'run');
    launch.free(800);
    assert.equal(launch.launch('three').placement.kind, 'run', 'already resident RSS must not prevent a fitting launch');
    assert.equal(launch.launch('four').placement.kind, 'wait');
    assert.equal(launch.events.find(e => e.kind === 'placed' && e.taskId === 'three')?.memory?.heldMb, 1200);
    assert.equal(launch.events.find(e => e.kind === 'refused' && e.taskId === 'four')?.memory?.heldMb, 1800);
  } finally { launch.pool.cancel('done'); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUBAGENT-FLEET-MEMORY-ADMIT-REPAIR',
  title: 'Host admission includes alternative bodies and counts resident RSS once',
  async run(ctx) {
    alternativeBody();
    fallingFree();
    ctx.recorder.event('subagent.memory-repair', { entry: 'FleetPool.launch/tick', universe: 'test' });
    return { ok: true };
  },
}];
