import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { requestStop } from '../agent/stop-request.js';
import { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import { ackPendingRemoteStops, type StallHolder } from './stall-door.js';

test('STALL-DOOR-CROSS-PROCESS-2: pending row then stopped ack from the process that owns w1', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'stall-door-cross-2-'));
  const ledger = join(dir, 'stop.jsonl');
  const db = join(dir, 'workers.sqlite');
  const owner = new WorkerRegistryStore(db);
  const requester = new WorkerRegistryStore(db);
  try {
    owner.registerWorker({ id: 'w1', kind: 'script', owner: 'process-b' });
    const holder: StallHolder = { owns: (id) => id === 'w1', stop: () => true };
    const request = { who: 'test:process-a', target: 'worker:w1', reason: 'remote stop' };
    const pending = await requestStop(request, {
      worker: async (id) => {
        const queued = requester.enqueueRemoteStop(id, request.who, request.reason);
        return { kind: 'worker', id, stopped: false, alreadyEnded: false, reason: queued?.state === 'pending' ? 'pending' : 'not-found' };
      },
    }, { ledgerPath: ledger });
    expect(requester.remoteStopState('w1')).toBe('pending');
    expect(pending.outcome.stopped).toBe(false);
    expect(pending.outcome.reason).toBe('pending');
    const acked = await ackPendingRemoteStops({ holders: [holder], store: owner, ledgerPath: ledger });
    expect(acked).toHaveLength(1);
    expect(acked[0]?.outcome.stopped).toBe(true);
    expect(acked[0]?.row).toMatchObject({ who: 'test:process-a', target: 'worker:w1', stopped: true, reason: 'remote stop' });
    expect(owner.remoteStopState('w1')).toBe('stopped');
    const rows = readFileSync(ledger, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { reason?: string; stopped: boolean });
    expect(rows.map((row) => [row.reason, row.stopped])).toEqual([['remote stop', false], ['remote stop', true]]);
  } finally {
    owner.close();
    requester.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
