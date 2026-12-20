import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { codexBackend, runAgentMission } from '../../../agent-mission/driver.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { spawnHarnessWorker } from '../../../turn-capsule/harness-worker.js';
import { AgentWorkerBridge } from '../../../nexus/worker-registry/agent-worker.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createChildHarnessFleetDriver } from '../../../worker/fleet-child-harness.js';
import { createSubagentFleetDriver } from '../../../worker/fleet-subagent.js';
import { createWorkerFleet } from '../../../worker/fleet.js';
import { loadModelArgvSeeds } from '../fleet/child-harness-eln-model-argv.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const scenario: SimWorldScenario = {
  id: 'GOAL-MISSION-DESCENDANT-PID-RECORD-PROOF',
  title: 'Run-doctor can read the current PID through two generations of workers',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'repo');
    mkdirSync(repo, { recursive: true });
    const store = new WorkerRegistryStore(join(ctx.universeRoot, 'nexus', 'worker-registry.sqlite'));
    const caps = (id: string) => JSON.parse(store.getWorker(id)!.capabilitiesJson ?? '{}');
    const parent = 'root';
    const [fixture] = loadModelArgvSeeds();
    assert(fixture);
    const previousRoot = getTestStateRoot();
    const previousParent = process.env.ELANOUS_PARENT_WORKER_ID;
    let launchParent: string | undefined;
    try {
      store.registerWorker({ id: parent, kind: 'pane-agent' });
      const child = Object.assign(new EventEmitter(), { pid: process.pid + 1 });
      let failStart: 'sync' | 'async' | undefined;
      const harness = createChildHarnessFleetDriver({
        git(_cwd, args) {
          if (args[0] === 'worktree' && args[1] === 'add') mkdirSync(args[4]!, { recursive: true });
          return args[0] === 'rev-parse' ? 'base0\n' : '';
        },
        start(_argv, _cwd, env) {
          if (failStart === 'sync') throw new Error('spawn unavailable');
          if (failStart === 'async') {
            const failed = new EventEmitter();
            setImmediate().then(() => failed.emit('error', new Error('spawn ENOENT')));
            return failed as ChildProcess;
          }
          launchParent = env.ELANOUS_PARENT_WORKER_ID;
          queueMicrotask(() => child.emit('spawn'));
          return child as unknown as ChildProcess;
        },
        rssBytes: () => null,
      });
      const subagent = createSubagentFleetDriver({
        spawn: () => ({ id: 'inline', done: Promise.resolve({ ok: true, text: 'done' }) }),
        steer: () => '', abort: () => true,
      });
      const fleet = createWorkerFleet({ store, drivers: [harness, subagent] });
      const request = { parent, owner: 'sim', goal: fixture.goal };
      const launch = () => fleet.spawn({ ...request, target: 'child-harness',
        params: { repo, runtime: 'eln-model', model: fixture.model, budget: JSON.stringify({ turns: 1 }) } });
      const launched = await launch();
      assert(launched.ok, launched.ok ? '' : launched.refused);
      const id = launched.workerId;
      assert.equal(store.getWorker(id)?.parent, parent);
      assert.equal(caps(id).pid, child.pid);
      assert.equal(caps(id).model, fixture.model);
      child.emit('close', 1);
      await setImmediate();
      await fleet.collect(id);
      const sub = await fleet.spawn({ ...request, parent: id, target: 'subagent' });
      assert(sub.ok);
      assert.equal(store.getWorker(sub.workerId)?.parent, id);
      assert.equal(caps(sub.workerId).pid, process.pid);
      new AgentWorkerBridge({ store, seat: parent }).spawnWorker({
        workerId: 'agent', parent, fanout: id, goal: fixture.goal, kind: 'inline-agent',
      });
      assert.equal(caps('agent').pid, process.pid);
      assert.equal(caps('agent').parentSeat, parent.toUpperCase());
      const refusal = await fleet.spawn({ ...request, target: 'subagent', goal: '' });
      assert(!refusal.ok && refusal.refused.includes('needs a goal'));
      assert(store.listWorkers().some(row => row.parent === parent && row.actualState === 'failed' && row.id !== id));
      failStart = 'sync';
      const failure = await launch();
      assert(!failure.ok && failure.refused.includes('spawn unavailable'));
      assert.equal(store.listWorkers().filter(row => row.parent === parent && row.actualState === 'failed' && row.id !== id).length, 2);
      ctx.recorder.event('spawn.refused', { reason: refusal.refused });

      failStart = 'async';
      const missing = await launch();
      assert(!missing.ok && missing.refused.includes('ENOENT'), 'asynchronous spawn must refuse');
      assert.equal(store.listWorkers().filter(row => row.parent === parent && row.actualState === 'failed' && row.id !== id).length, 3);

      const detached = (pid: number) => spawnHarnessWorker({
        workerId: 'detached', kind: 'run-detached', registry: store, pid, goal: fixture.goal, sessionId: 'sim', onStop: () => {},
      });
      detached(child.pid).stop();
      detached(child.pid + 1);
      assert.equal(caps('detached').pid, child.pid + 1, 'replacement detached PID');
      assert.equal(store.getWorker('detached')?.actualState, 'working');
      store.registerWorker({ id: 'detached', kind: 'pane-agent' });
      assert(!('pid' in caps('detached')), 'unknown PID must replace the old PID');
      assert.deepEqual(caps('detached').bindings, ['pty', 'els-control']);

      assert.equal(launchParent, id, 'fleet must supply the registered parent');
      setTestStateRoot(ctx.universeRoot);
      process.env.ELANOUS_PARENT_WORKER_ID = launchParent;
      const seen: number[] = [];
      const result = await runAgentMission({
        mission: fixture.goal, repo, branch: 'fixture', agent: codexBackend,
        followUp: 'Check again', resources: 'off', memory: false, enhance: false, commit: false,
        screensDir: join(repo, 'screens'), evidence: { kind: 'doc', dirRel: '.', glob: /fixture/ },
      }, {
        createWorktree: (() => ({ path: repo, branch: 'fixture', base: 'HEAD' })) as never,
        recordWorktreeProvenance: () => {}, emitContextEvent: () => {}, emitExternalEvent: () => {},
        workerId: 'mission',
        checkEvidence: () => ({ ok: true, path: repo }),
        runCodexExec: async ({ onSpawn }) => {
          onSpawn?.(child.pid + seen.length + 1, () => {});
          seen.push(caps('mission').pid);
          return { ok: true, reason: 'success', exitCode: 0, sessionId: 'session',
            result: 'done', numTurns: 1, malformedLines: 0 };
        },
      });
      assert(result.ok, result.reason);
      assert.deepEqual(seen, [child.pid + 1, child.pid + 2]);
      assert.equal(store.getWorker('mission')?.parent, id);
      assert.deepEqual(caps('mission').bindings, ['pty']);
      ctx.recorder.event('mission.restarted', { starts: seen.length });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error).replaceAll('\n', ' '));
    } finally {
      if (previousParent === undefined) delete process.env.ELANOUS_PARENT_WORKER_ID;
      else process.env.ELANOUS_PARENT_WORKER_ID = previousParent;
      setTestStateRoot(previousRoot ?? null);
      store.close();
    }
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  scenario,
  { ...scenario, id: 'GOAL-REPAIR-48674-PROOF' },
];
