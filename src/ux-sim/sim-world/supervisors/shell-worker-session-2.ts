import { createElsCore } from '../../../els/core.js';
import { emptyJournal } from '../../../els/space.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import type { WorkerRow } from '../../../nexus/worker-registry/types.js';
import { createShellRegistry } from '../../../shell-runner/registry.js';
import { createShellWorkerSessionBridge } from '../../../shell-runner/shell-worker-session.js';
import type { SimWorldScenario } from '../types.js';
import { makeSimShellHandle } from './shell-worker-session.js';

const cell = 'SHELL-WORKER-SESSION-2';
type WorkerSnapshot = Pick<WorkerRow, 'id' | 'kind' | 'actualState'>;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: cell,
  title: 'A background command retains one shell session worker and completes exactly once',
  async run(ctx) {
    let journal = emptyJournal();
    const elsCore = createElsCore({
      load: () => journal,
      save: (next) => { journal = next; },
      spawn: () => { throw new Error('A synthetic shell session must use a virtual pane'); },
    });
    const shellRegistry = createShellRegistry();
    const store = new WorkerRegistryStore(':memory:');
    const bridge = createShellWorkerSessionBridge({
      shellRegistry, elsCore, store, ws: `SIM-WS-${ctx.seed}`, cwd: ctx.universeRoot,
      bindOnRegister: ctx.engine === 'graph' ? 'all' : 'explicit',
    });

    try {
      const shellId = `build-s${ctx.seed}`;
      const sim = makeSimShellHandle(shellId);
      if (ctx.engine === 'graph') {
        shellRegistry.register(sim.handle);
      } else {
        bridge.registerShell(sim.handle, { command: 'printf BUILD_OK' });
      }

      const snapshot = (): WorkerSnapshot[] => store.listWorkers()
        .map(({ id, kind, actualState }) => ({ id, kind, actualState }));
      const started = snapshot();
      if (!sim.handle.background() || !bridge.getBinding(shellId)?.backgrounded) {
        return { ok: false, reason: 'command-did-not-background', diff: JSON.stringify(started) };
      }
      const backgrounded = snapshot();

      // The command boundary and resolved result both report completion.
      sim.done(0, 10);
      await sim.handle.result;
      const workers = [started, backgrounded, snapshot()];
      const stateTransitions = store.eventsSince(0)
        .filter((event) => event.type === 'state')
        .map(({ workerId, fromState, toState }) => ({ workerId, transition: `${fromState}->${toState}` }));
      const data = { workers, stateTransitions };
      ctx.recorder.event(cell, data);

      const expectedId = `shell-${shellId}`;
      const expectedStates = ['working', 'working', 'done'];
      const stableWorker = workers.every((rows, index) =>
        rows.length === 1 && rows[0]?.id === expectedId && rows[0].kind === 'shell'
        && rows[0].actualState === expectedStates[index]);
      if (!stableWorker || stateTransitions.length !== 1 || stateTransitions[0]?.workerId !== expectedId
        || stateTransitions[0]?.transition !== 'working->done') {
        return { ok: false, reason: 'shell-worker-lifecycle-mismatch', diff: JSON.stringify(data) };
      }
      return { ok: true };
    } finally {
      bridge.dispose();
      shellRegistry.dispose();
      store.close();
    }
  },
}];
