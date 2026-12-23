// POST-LAND-CORE-48674: exercise real worker handles and in-memory registry; PIDs and exits are synthetic.
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { spawnHarnessWorker } from '../../../turn-capsule/harness-worker.js';
import { capsuleDoneFromDetachedRun } from '../../../turn-capsule/capsule-sources.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-48674-PROOF',
  title: 'Detached worker replacement fences late state and completion from the old generation',
  async run(ctx) {
    const registry = new WorkerRegistryStore(':memory:');
    try {
      for (const exitCode of [0, 1]) {
        const id = `scene-${exitCode}`;
        const base = { workerId: id, kind: 'run-detached' as const, goal: 'scene', sessionId: 'scene', registry, onStop: () => {} };
        const first = spawnHarnessWorker({ ...base, pid: 111 });
        const oldGeneration = registry.getWorker(id)!.generation;
        const second = spawnHarnessWorker({ ...base, pid: 222 });
        const replacement = registry.getWorker(id)!;
        if (replacement.generation <= oldGeneration) return simWorldFailure(JSON.stringify(replacement), 'replacement gets a newer generation');
        first.markNeedsApproval();
        first.markWorking();
        first.complete(capsuleDoneFromDetachedRun({ runId: id, sessionId: 'scene', exitCode, output: '', startedAt: 1, endedAt: 2 }));
        const current = registry.getWorker(id)!;
        if (current.generation !== replacement.generation || current.actualState !== 'working' || JSON.parse(current.capabilitiesJson ?? '{}').pid !== 222)
          return simWorldFailure(JSON.stringify(current), `old exit ${exitCode} must not change the replacement PID or state`);
        second.markNeedsApproval();
        if (registry.getWorker(id)?.actualState !== 'needs-approval') return simWorldFailure(id, 'current handle can request approval');
        second.markWorking();
        second.complete(capsuleDoneFromDetachedRun({ runId: id, sessionId: 'scene', exitCode: 0, output: '', startedAt: 1, endedAt: 2 }));
        if (registry.getWorker(id)?.actualState !== 'done') return simWorldFailure(id, 'current handle can complete normally');
        ctx.recorder.event('worker-generation-fenced', { oldGeneration, generation: replacement.generation, oldExitCode: exitCode, pid: 222 });
      }
      return { ok: true };
    } finally { registry.close(); }
  },
}];
