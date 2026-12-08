// LOOP-RUN-REMOTE-WORKER ③ — real registry and launch admission, synthetic clock and processes.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { claimLaunch, finishLaunch, launchAlive, loadRunTimeoutPolicy, recordLaunchPid } from '../../../loops/trigger-launch.js';
import { listFires, openTriggerRegistry, registerTrigger, tickTriggers, type TriggerTickDeps } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

async function burst(ctx: SimWorldScenarioContext, name: string, cap: number, due: number, dead = false) {
  const root = join(ctx.universeRoot, name);
  const stateRoot = join(root, 'state');
  mkdirSync(root, { recursive: true });
  const policyPath = join(root, 'trigger-registry.yaml');
  writeFileSync(policyPath, `version: 1
run_concurrency: { hq_max: ${cap} }
run_timeout: { default_sec: 300, lag_warn_sec: 120, defer_sec: 30 }
`);
  const db = openTriggerRegistry(stateRoot);
  let clock = Date.parse('2026-12-07T12:00:00Z');
  const alive = new Map<number, number>();
  const spawns: { runId: string; pid: number }[] = [];
  const unexpected = async (): Promise<never> => { throw new Error('unexpected simulation side effect'); };
  const deps: TriggerTickDeps = {
    now: () => new Date(clock),
    vars: { stateRoot, seatState: root },
    runGraph: unexpected, postCard: unexpected, scheduleAction: unexpected,
    launcher: {
      root,
      timeouts: loadRunTimeoutPolicy(policyPath),
      async start(launch) {
        const pid = 1000 + spawns.length;
        spawns.push({ runId: launch.runId, pid });
        alive.set(pid, clock);
        ctx.recorder.event('hq-cap.spawn', { case: name, graphId: launch.graphId, alive: alive.size });
        return { pid, pidStartedAt: new Date(clock).toISOString() };
      },
      alive: (pid, at) => launchAlive(pid, at, key => alive.get(key) ?? null, 0),
      stop: () => { throw new Error('unexpected process stop'); },
    },
  };
  try {
    if (dead) {
      const at = new Date(clock).toISOString();
      const deadGraph = `${name}-dead`;
      claimLaunch(db, { runId: 'dead', graphId: deadGraph, window: at, attempt: 1, launchKey: `${deadGraph}@window#1`,
        graphPath: join(root, `${deadGraph}.yaml`), startedAt: at, timeoutSec: 300, inputJson: '{}' });
      recordLaunchPid(db, 'dead', 999, at);
    }
    const ids = Array.from({ length: due }, (_, i) => `due-${i}`);
    for (const graphId of ids) {
      const file = join(root, `${graphId}.yaml`);
      writeFileSync(file, `graph_id: ${graphId}\n`);
      ctx.recorder.event('hq-cap.due', { case: name, graphId });
      registerTrigger(db, {
        graphId, file, owner: 'SIM', cron: '0 * * * *', timeZone: 'UTC',
        goal: { kind: 'file-mtime', path: join(root, `${graphId}.goal`) },
        goalDeadlineMin: 5, maxAttempts: 2, backoffSec: [30], cutoverAfter: 0, staleAfterMin: 30,
      }, { now: new Date(clock - 60_000) });
    }
    const events = await tickTriggers(db, deps);
    const deferred = events.filter(e => e.event === 'deferred');
    const first = spawns.length;
    const fires = ids.flatMap(id => listFires(db, id));
    const failed = fires.filter(f => !['running', 'retry-wait'].includes(f.status));
    const deferredFires = fires.filter(f => f.status === 'retry-wait');
    const reason = `run_concurrency.hq_max=${cap} reached (live=`;
    ctx.recorder.event('hq-cap.burst', { case: name, cap, first, deferred: deferred.length, failed: failed.length });
    if (first !== cap || fires.length !== due || failed.length || deferred.length !== due - cap ||
        deferredFires.length !== due - cap ||
        deferred.some(e => !e.detail?.startsWith(reason)) ||
        deferredFires.some(f => f.attempt !== 0 || !f.error?.startsWith(`deferred: ${reason}`))) {
      return `${name}: launched ${first}/${cap}, deferred ${deferred.length}/${due - cap}, failed ${failed.length}, or incorrect attempts/reasons`;
    }
    if (deferred.length) {
      const released = spawns[0]!;
      alive.delete(released.pid);
      finishLaunch(db, released.runId, 'done', new Date(clock).toISOString());
      clock += 60_000;
      const next = await tickTriggers(db, deps);
      const resumed = next.filter(e => e.event === 'launched');
      if (resumed.length !== 1 || !deferred.some(e => e.graphId === resumed[0]!.graphId) ||
          listFires(db, resumed[0]!.graphId)[0]?.attempt !== 1 || alive.size !== cap) {
        return `${name}: next tick did not resume one deferred window on its original attempt`;
      }
    }
    return null;
  } finally { db.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HQ-CAP-REMOTE',
  title: '30 simultaneous due runs stay at or under hq_max; the rest defer without failing',
  async run(ctx) {
    const problems = [
      await burst(ctx, 'main', 7, 30),
      await burst(ctx, 'dead-pid', 1, 1, true),
      await burst(ctx, 'changed-yaml', 3, 30),
    ].filter(Boolean);
    return problems.length ? { ok: false, diff: problems.join('\n'), reason: 'HQ concurrency cap' } : { ok: true };
  },
}];
