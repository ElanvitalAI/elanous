import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { tickDeps } from '../../../loops/trigger-cli.js';
import { listLaunches, loadRunTimeoutPolicy, readLaunch } from '../../../loops/trigger-launch.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, requestFire, tickTriggers } from '../../../loops/trigger-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');

async function replay(root: string, reflex: boolean) {
  const db = openTriggerRegistry(root);
  try {
    const now = new Date();
    const { condition, ...desk } = readTriggerDecl('graphs/triggers/gate-desk.yaml', repo);
    const policy = loadRunTimeoutPolicy();
    let pid = 1000;
    // Hold the think processes and defer running the desk child until its launch row is committed.
    const deps = tickDeps({
      now: () => now, isolate: null, hqGate: null, postCard: async () => 'card',
      launcher: {
        root: repo, alive: () => true, stop: () => 'stopped',
        timeouts: { ...policy, reserve: undefined, startRate: undefined, reflex: reflex ? policy.reflex : undefined },
        start: async () => ({ pid: ++pid, pidStartedAt: now.toISOString() }),
      },
    }, repo, root);
    deps.vars.seatState = root;
    // Recreate the incident's six-slot ordinary lane, independent of today's host and short-run policy.
    deps.tickLimit = 6;
    deps.tickThink = { ...deps.tickThink!, ceiling: 6 };
    deps.tickShort = undefined;
    deps.tickStages = new Map();
    async function fire(graphId: string) {
      registerTrigger(db, { ...desk, graphId, lane: graphId === desk.graphId ? desk.lane : undefined }, { now, packageRoot: repo });
      requestFire(db, graphId, now);
      return tickTriggers(db, deps, { only: graphId });
    }
    // #48501 incident: six live think runners occupy the ordinary spawn budget.
    for (let i = 0; i < 6; i++) await fire('think-' + i);
    const held = listLaunches(db).filter(row => row.status === 'running').length;
    submit(liveDeskStore(root), loadJobKinds(), {
      kind: 'pregate-light', by: 'SIM', params: { pr: '1', head: 'a'.repeat(40) },
    }, now.getTime());
    const events = await fire(desk.graphId);
    const [row] = listLaunches(db, { graphId: desk.graphId });
    const goal = join(root, 'gate-desk', 'last-dispatch.json');
    if (!row) return { held, deferred: events.find(e => e.event === 'deferred')?.detail, goal: existsSync(goal) };

    // Use the shipped run-launch body and recipe. The empty host registry keeps the job queued.
    const child = spawnElanousSync(['loop', 'trigger', 'run-launch', row.runId, '--state-root', root], {
      cwd: repo, stateDir: root, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: root, ELANOUS_CONFIG_DIR: root,
        NODE_ENV: process.env.NODE_ENV ?? 'production' },
    });
    const result = readLaunch(db, row.runId);
    const report = existsSync(goal) ? JSON.parse(readFileSync(goal, 'utf8')) : undefined;
    return { held, launched: events.some(e => e.event === 'launched'), exit: child.status, status: result?.status,
      error: result?.error ?? child.error?.message ?? child.stderr?.toString().slice(-500),
      queued: report?.queued?.['pregate-light']?.count, jobs: report?.launched?.length };
  } finally { db.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TICK-SPAWN-REFLEX-PROOF-FU',
  title: 'A reflex desk pass reaches job dispatch while think children fill the host cap',
  async run(ctx) {
    const before = await replay(join(ctx.universeRoot, 'shared'), false);
    const after = await replay(join(ctx.universeRoot, 'reflex'), true);
    ctx.recorder.event('gate-desk.reflex', { before, after });
    const ok = before.held === 6 && before.deferred?.includes('run_concurrency.tick_spawn: 6/6 children') && before.goal === false
      && after.held === 6 && after.launched && after.exit === 0 && after.status === 'done' && after.queued === 1 && after.jobs === 0;
    return ok ? { ok: true } : simWorldFailure(JSON.stringify({ before, after }));
  },
}];
