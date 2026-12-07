// [NEXUS-WORKER-REGISTRY-FU] — registry 쓰기(registerWorker·setDesiredState)는
// HQ control 신원이 주입된 소유 좌석 신원(ownerIdentity === row.owner)을 대입할 때만 허용(fail-closed / JUD-B #105414 must 1).
import { describe, expect, mock, test } from 'bun:test';
import type { CliWorkerSession, WorkerSessionEvent } from '../../agent-mission/cli-worker-session.js';
import { openCliWorkerTab, type CliWorkerTabBinding } from '../../els/cli-worker-tab.js';
import { createUnifiedWorkerRegistry, type WorkerCompletionEvent } from '../../els/worker-registry.js';
import { routeWorkerRegistry, WORKER_REGISTRY_ROUTES } from './api.js';
import { WorkerRegistryStore } from './store.js';

const FIXED_CLOCK = () => new Date('2026-01-01T00:00:00.000Z');
const desiredStatePath = (id: string) => WORKER_REGISTRY_ROUTES.setDesiredState.replace(':id', id);

describe('[NEXUS-WORKER-REGISTRY-FU] owner binding on registry writes', () => {
  test('hq-control + ownerIdentity === owner: register & steer succeed', () => {
    const store = new WorkerRegistryStore(':memory:', FIXED_CLOCK);
    try {
      const registerRes = routeWorkerRegistry(store, {
        method: 'POST', path: WORKER_REGISTRY_ROUTES.registerWorker,
        identity: 'hq-control', ownerIdentity: 'seat-A',
        body: { id: 'w1', kind: 'cli', owner: 'seat-A' },
      });
      expect(registerRes.status).toBe(200);
      expect(registerRes.body).toMatchObject({ id: 'w1', owner: 'seat-A' });
      const steerRes = routeWorkerRegistry(store, {
        method: 'POST', path: desiredStatePath('w1'),
        identity: 'hq-control', ownerIdentity: 'seat-A',
        body: { state: 'idle' },
      });
      expect(steerRes.status).toBe(200);
      expect(steerRes.body).toMatchObject({ id: 'w1', desiredState: 'idle' });
    } finally { store.close(); }
  });

  test('ownerIdentity mismatch: both writes 403', () => {
    const store = new WorkerRegistryStore(':memory:', FIXED_CLOCK);
    try {
      const registerRes = routeWorkerRegistry(store, {
        method: 'POST', path: WORKER_REGISTRY_ROUTES.registerWorker,
        identity: 'hq-control', ownerIdentity: 'seat-B',
        body: { id: 'w1', kind: 'cli', owner: 'seat-A' },
      });
      expect(registerRes.status).toBe(403);
      store.registerWorker({ id: 'w2', kind: 'cli', owner: 'seat-A' });
      const steerRes = routeWorkerRegistry(store, {
        method: 'POST', path: desiredStatePath('w2'),
        identity: 'hq-control', ownerIdentity: 'seat-B',
        body: { state: 'idle' },
      });
      expect(steerRes.status).toBe(403);
    } finally { store.close(); }
  });

  test('ownerIdentity absent: both writes 403', () => {
    const store = new WorkerRegistryStore(':memory:', FIXED_CLOCK);
    try {
      const registerRes = routeWorkerRegistry(store, {
        method: 'POST', path: WORKER_REGISTRY_ROUTES.registerWorker,
        identity: 'hq-control',
        body: { id: 'w1', kind: 'cli', owner: 'seat-A' },
      });
      expect(registerRes.status).toBe(403);
      store.registerWorker({ id: 'w2', kind: 'cli', owner: 'seat-A' });
      const steerRes = routeWorkerRegistry(store, {
        method: 'POST', path: desiredStatePath('w2'),
        identity: 'hq-control',
        body: { state: 'idle' },
      });
      expect(steerRes.status).toBe(403);
    } finally { store.close(); }
  });

  test('seat identity alone: both writes 403', () => {
    const store = new WorkerRegistryStore(':memory:', FIXED_CLOCK);
    try {
      const registerRes = routeWorkerRegistry(store, {
        method: 'POST', path: WORKER_REGISTRY_ROUTES.registerWorker,
        identity: 'seat-A', ownerIdentity: 'seat-A',
        body: { id: 'w1', kind: 'cli', owner: 'seat-A' },
      });
      expect(registerRes.status).toBe(403);
      store.registerWorker({ id: 'w2', kind: 'cli', owner: 'seat-A' });
      const steerRes = routeWorkerRegistry(store, {
        method: 'POST', path: desiredStatePath('w2'),
        identity: 'seat-A', ownerIdentity: 'seat-A',
        body: { state: 'idle' },
      });
      expect(steerRes.status).toBe(403);
    } finally { store.close(); }
  });

  test('unknown worker id on setDesiredState: 404', () => {
    const store = new WorkerRegistryStore(':memory:', FIXED_CLOCK);
    try {
      const steerRes = routeWorkerRegistry(store, {
        method: 'POST', path: desiredStatePath('ghost'),
        identity: 'hq-control', ownerIdentity: 'seat-A',
        body: { state: 'idle' },
      });
      expect(steerRes.status).toBe(404);
    } finally { store.close(); }
  });
});

test('[CLI-WORKER-ADAPTER-4] one CLI session retains its owner, identity and stop handle', async () => {
  const store = new WorkerRegistryStore(':memory:', FIXED_CLOCK);
  const registry = createUnifiedWorkerRegistry({ store, now: FIXED_CLOCK });
  let emit: ((event: WorkerSessionEvent) => void) | undefined;
  const session: CliWorkerSession = {
    engine: 'codex',
    onEvent(cb) { emit = cb; return () => { emit = undefined; }; },
    send: async () => {},
    steer: async () => {},
    answer: async () => {},
    interrupt: mock(async () => {}),
    close: mock(async () => {}),
  };
  let paneCount = 0;
  const binding: CliWorkerTabBinding = {
    core: {
      openVirtual: () => ({ exitCode: 0, message: JSON.stringify({ pane: `pane-${++paneCount}` }) }),
      patchVirtual: () => ({ exitCode: 0, message: '' }),
      closeVirtual: () => ({ exitCode: 0, message: '' }),
    },
    registry, session, owner: 'seat-A', ws: 'sim', cwd: '/', title: 'hand',
  };
  const stopped = mock((_event: WorkerCompletionEvent) => {});
  registry.onCompletion(stopped);
  try {
    const [first, repeated] = await Promise.all([openCliWorkerTab(binding), openCliWorkerTab(binding)]);
    expect(repeated).toBe(first);
    expect(paneCount).toBe(1);
    await expect(openCliWorkerTab({ ...binding, owner: 'seat-B' })).rejects.toThrow();
    const steer = (ownerIdentity: string) => routeWorkerRegistry(store, {
      method: 'POST', path: desiredStatePath(first.worker.id),
      identity: 'hq-control', ownerIdentity, body: { state: 'idle' },
    });
    expect(steer('seat-B').status).toBe(403);
    expect(steer('seat-A').status).toBe(200);
    emit?.({ kind: 'state', state: 'needs-approval' });
    expect(store.listWorkers()).toMatchObject([{
      id: first.worker.id, kind: 'cli', owner: 'seat-A', actualState: 'needs-approval', desiredState: 'idle',
    }]);
    expect(repeated.stop('operator stop')).toBe(true);
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(session.interrupt).toHaveBeenCalledTimes(1);
    expect(session.close).toHaveBeenCalledTimes(1);
    expect(stopped).toHaveBeenCalledTimes(1);
    expect(stopped).toHaveBeenCalledWith(expect.objectContaining({
      workerId: first.worker.id, kind: 'cli', outcome: 'stopped', reason: 'operator stop',
    }));
    expect(await openCliWorkerTab(binding)).toBe(first);
    expect(store.listWorkers()).toMatchObject([{
      id: first.worker.id, kind: 'cli', owner: 'seat-A', actualState: 'failed',
    }]);
  } finally { registry.dispose(); store.close(); }
});
