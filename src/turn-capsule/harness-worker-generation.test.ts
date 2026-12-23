import { describe, expect, test } from 'bun:test';
import { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import { spawnHarnessWorker } from './harness-worker.js';
import { capsuleDoneFromDetachedRun } from './capsule-sources.js';

describe('detached worker generations', () => {
  test('replacement during a terminal-state watch notification fences the old result', () => {
    const registry = new WorkerRegistryStore(':memory:');
    try {
      const base = { workerId: 'same', kind: 'run-detached' as const, goal: 'test', sessionId: 's', registry, onStop: () => {} };
      const first = spawnHarnessWorker({ ...base, pid: 111 });
      let replaced = false;
      registry.subscribe((event) => {
        if (!replaced && event.type === 'state' && event.toState === 'done') {
          replaced = true;
          spawnHarnessWorker({ ...base, pid: 222 });
        }
      });
      first.complete(capsuleDoneFromDetachedRun({ runId: 'same', sessionId: 's', exitCode: 0, output: '', startedAt: 1, endedAt: 2 }));
      expect(replaced).toBe(true);
      expect(registry.getWorker('same')?.actualState).toBe('working');
      expect(registry.eventsSince(0).filter((event) => event.type === 'result')).toHaveLength(0);
    } finally { registry.close(); }
  });
  test('late state and completion of an old handle do not change the replacement', () => {
    const registry = new WorkerRegistryStore(':memory:');
    try {
      const base = { workerId: 'same', kind: 'run-detached' as const, goal: 'test', sessionId: 's', registry, onStop: () => {} };
      const first = spawnHarnessWorker({ ...base, pid: 111 });
      const second = spawnHarnessWorker({ ...base, pid: 222 });
      const generation = registry.getWorker('same')!.generation;
      first.markNeedsApproval();
      expect(registry.getWorker('same')).toMatchObject({ generation, actualState: 'working' });
      expect(JSON.parse(registry.getWorker('same')!.capabilitiesJson!).pid).toBe(222);
      first.complete(capsuleDoneFromDetachedRun({ runId: 'same', sessionId: 's', exitCode: 1, output: '', startedAt: 1, endedAt: 2 }));
      expect(registry.getWorker('same')).toMatchObject({ generation, actualState: 'working' });
      expect(JSON.parse(registry.getWorker('same')!.capabilitiesJson!).pid).toBe(222);
      second.markNeedsApproval();
      expect(registry.getWorker('same')?.actualState).toBe('needs-approval');
      second.markWorking();
      second.complete(capsuleDoneFromDetachedRun({ runId: 'same', sessionId: 's', exitCode: 0, output: '', startedAt: 1, endedAt: 2 }));
      expect(registry.getWorker('same')?.actualState).toBe('done');
    } finally { registry.close(); }
  });
});
