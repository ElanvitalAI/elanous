// Four synthetic edges enter the existing pool; workspace edges use the landed
// capsule base-sync scenes as run ports, without inventing a snapshot scheduler.
// Observation: pool snapshots/events. Evidence: literal intermediate and terminal
// checks. Recovery: redispatch, quota recovery, and pinned/serialized worktrees.
import { createFleetPool, type BodyFact, type PoolEnvelope, type TaskResult } from '../../../worker/fleet-pool.js';
import { poolWorld, flushPool } from '../worker/fleet-pool.js';
import { simWorldScenarios as baseScenes } from '../worker/GOAL-CAPSULE-WORKTREE-BASE-SYNC-PROOF.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const body = (id: string): BodyFact => ({ id, host: id, kind: 'in-process', universe: 'test', online: true, ramTotalMb: 8000, ramFreeMb: 2000 });
const envelope = (taskId: string, payer: string | null = null): PoolEnvelope =>
  ({ taskId, payer, universe: 'test', description: 'Synthetic fleet edge', prompt: 'Verify capsule edge', bodies: ['in-process'] });
function check(name: string, got: unknown, want: unknown): void {
  if (JSON.stringify(got) !== JSON.stringify(want)) throw Error(`${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
}

async function hostLoss(ctx: SimWorldScenarioContext) {
  const w = poolWorld({ bodies: [body('fixture-primary'), body('fixture-spare')] });
  try {
    w.pool.launch(envelope('lost-host'));
    const lost = w.pending[0]!;
    lost.ctx.checkpoint('prepared', { complete: true });
    w.remove(lost.body.id);
    w.vanish(p => p === lost);
    w.pool.tick();
    await flushPool();
    check('lost attempt aborted', lost.ctx.signal.aborted, true);
    check('resumed elsewhere', w.pending.map(p => [p.body.id !== lost.body.id, p.env.resume?.step]), [[true, 'prepared']]);
    // A dead body's late success must not win over the replacement.
    lost.resolve({ ok: true, output: 'stale result' });
    await flushPool();
    await w.finish(() => true, () => 'recovered result');
    const s = w.pool.snapshot();
    ctx.recorder.event('host-loss', { snapshot: s, notes: w.notes });
    // Host loss does not spend an attempt (fleet-pool contract, #57111).
    check('recovery and dedupe', [s.redispatched, s.duplicatesDropped, s.delivered, s.failed, s.leases.length, s.queued,
      w.notes.map(n => [n.summary, n.attempts, n.resumedFrom])], [1, 1, 1, 0, 0, 0, [['recovered result', 1, 'prepared']]]);
  } finally { w.pool.cancel('scene cleanup'); }
}

async function quota(ctx: SimWorldScenarioContext) {
  const payer = 'fixture-brain';
  const w = poolWorld({ bodies: [body('fixture-local')], gates: { [payer]: { concurrency: null, factor: 0 } } });
  try {
    w.pool.launch(envelope('quota-held', payer));
    w.pool.launch(envelope('independent'));
    check('exhausted brain does not block independent work', [w.pending.map(p => p.env.taskId), w.pool.snapshot().queued], [['independent'], 1]);
    await w.finish();
    check('no brain execution or result before recovery', [w.pending.length, w.notes.map(n => n.taskId)], [0, ['independent']]);
    w.gates[payer] = { concurrency: null, factor: 1 };
    w.pool.tick();
    check('quota recovery releases the queued task', w.pending.map(p => p.env.taskId), ['quota-held']);
    await w.finish();
    const s = w.pool.snapshot();
    ctx.recorder.event('brain-quota', { snapshot: s, notes: w.notes });
    check('once per task, no leases', [s.delivered, s.failed, s.queued, s.leases.length, w.notes.map(n => n.attempts)], [2, 0, 0, 0, [1, 1]]);
  } finally { w.pool.cancel('scene cleanup'); }
}

// Reuse #49851's real Git fixtures: two writers on one pinned repository and
// moving main versus a dispatched SHA through createChildHarnessFleetDriver.
// These are the currently landed L3 worktree interface, not proof of pending L1/CoW.
async function workspace(ctx: SimWorldScenarioContext, sceneId: string) {
  const scene = baseScenes.find(s => s.id === sceneId);
  if (!scene) throw Error(`Missing capsule base-sync predecessor scene: ${sceneId}`);
  const w = poolWorld({ bodies: [{ ...body('fixture-workspace'), kind: 'child-harness' }] });
  let calls = 0;
  const notes: TaskResult[] = [];
  const pool = createFleetPool({ captain: 'fixture-workspace-owner', policy: w.policy,
    ports: { ...w.ports, run: async (_env, selected) => {
      calls++;
      check('placement uses the child harness', selected.kind, 'child-harness');
      const result = await scene.run(ctx);
      return { ok: result.ok, output: result.ok ? 'workspace verified' : JSON.stringify(result) };
    } }, deliver: n => notes.push({ ok: n.ok, output: n.summary }),
  });
  try {
    pool.launch({ ...envelope(sceneId), bodies: ['child-harness'], artifact: true });
    await pool.idle();
    const s = pool.snapshot();
    ctx.recorder.event('workspace-edge', { sceneId, calls, snapshot: s, notes });
    check('real pool run and workspace proof', [calls, notes, s.delivered, s.failed, s.leases.length, s.queued],
      [1, [{ ok: true, output: 'workspace verified' }], 1, 0, 0, 0]);
  } finally { pool.cancel('scene cleanup'); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'GOAL-SUBAGENT-FLEET-SIM-EDGE-PACK-PROOF', title: 'Host loss resumes a checkpoint and drops the late result', run: hostLoss },
  { id: 'SUBAGENT-FLEET-BRAIN-QUOTA', title: 'Exhausted brain waits while independent work runs, then recovers', run: quota },
  { id: 'SUBAGENT-FLEET-CONCURRENT-WRITER', title: 'Concurrent writers serialize on one pinned Git snapshot',
    run: (ctx: SimWorldScenarioContext) => workspace(ctx, 'CAPSULE-BASE-SYNC-CONCURRENT') },
  { id: 'SUBAGENT-FLEET-STALE-HEAD', title: 'Moving main cannot replace the dispatched capsule head',
    run: (ctx: SimWorldScenarioContext) => workspace(ctx, 'GOAL-CAPSULE-WORKTREE-BASE-SYNC-PROOF') },
].map(scene => ({ ...scene, async run(ctx: SimWorldScenarioContext) {
  try { await scene.run(ctx); return { ok: true }; }
  catch (error) { return { ok: false, reason: String(error), diff: String(error) }; }
} }));
