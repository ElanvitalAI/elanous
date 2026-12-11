import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultStopDoors, requestStop } from '../agent/stop-request.js';
import { createUnifiedWorkerRegistry } from '../els/worker-registry.js';
import { AgentWorkerBridge, bridgeHolder, getActiveAgentWorkerBridge, registryHolder, setActiveAgentWorkerBridge } from '../nexus/worker-registry/agent-worker.js';
import { getTestStateRoot, nexusRootDir, setTestStateRoot } from '../nexus/paths.js';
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

test('STALL-DOOR-CROSS-PROCESS-2: defaultStopDoors keeps refused=not-owner with reason=pending and recovers from ledger read/write failures', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'stall-door-cross-2-rw-'));
  const nexusDir = join(dir, 'nexus');
  const ledger = join(dir, 'stop.jsonl');
  const badLedger = join(dir, 'unwritable-ledger');
  mkdirSync(nexusDir, { recursive: true });
  mkdirSync(badLedger, { recursive: true });
  const prevNexus = process.env.ELANOUS_NEXUS_DIR;
  const prevTestRoot = getTestStateRoot() ?? null;
  const prevBridge = getActiveAgentWorkerBridge();
  process.env.ELANOUS_NEXUS_DIR = nexusDir;
  setTestStateRoot(nexusDir);
  const db = join(nexusRootDir(), 'worker-registry.sqlite');
  const ownerStore = new WorkerRegistryStore(db);
  const ownerRegistry = createUnifiedWorkerRegistry({ store: ownerStore });
  const ownerBridge = new AgentWorkerBridge({ store: ownerStore, tabs: ownerRegistry });
  const ownerHolders: StallHolder[] = [registryHolder(ownerRegistry), bridgeHolder(ownerBridge)];
  try {
    ownerBridge.spawnWorker({ workerId: 'w-read', kind: 'inline-agent', goal: 'work', parent: 'p', fanout: 'sim' }, () => {});
    ownerBridge.spawnWorker({ workerId: 'w-write', kind: 'inline-agent', goal: 'work', parent: 'p', fanout: 'sim' }, () => {});
    setActiveAgentWorkerBridge(null);

    const pendingRead = await requestStop({ who: 'test:process-a', target: 'worker:w-read', reason: 'remote stop' }, defaultStopDoors(), { ledgerPath: ledger });
    expect(pendingRead.outcome).toEqual({ kind: 'worker', id: 'w-read', stopped: false, alreadyEnded: false, refused: 'not-owner', reason: 'pending' });
    expect(ownerStore.remoteStopState('w-read')).toBe('pending');

    let throwReadOnce = true;
    const readOrig = ownerStore.pendingRemoteStops.bind(ownerStore);
    const readFaultStore = Object.assign(Object.create(ownerStore) as typeof ownerStore, {
      pendingRemoteStops: () => {
        if (throwReadOnce) { throwReadOnce = false; throw new Error('injected read failure'); }
        return readOrig();
      },
    });
    expect(await ackPendingRemoteStops({ holders: ownerHolders, store: readFaultStore, ledgerPath: ledger })).toEqual([]);
    expect(ownerStore.remoteStopState('w-read')).toBe('pending');
    const recoveredRead = await ackPendingRemoteStops({ holders: ownerHolders, store: readFaultStore, ledgerPath: ledger });
    expect(recoveredRead).toHaveLength(1);
    expect(recoveredRead[0]?.outcome.stopped).toBe(true);
    expect(ownerStore.remoteStopState('w-read')).toBe('stopped');

    const pendingWrite = await requestStop({ who: 'test:process-a', target: 'worker:w-write', reason: 'write fail stop' }, defaultStopDoors(), { ledgerPath: badLedger });
    expect(pendingWrite.outcome).toMatchObject({ refused: 'not-owner', reason: 'pending', stopped: false });
    expect(ownerStore.remoteStopState('w-write')).toBe('pending');

    let throwAckOnce = true;
    const ackOrig = ownerStore.ackRemoteStop.bind(ownerStore);
    const writeFaultStore = Object.assign(Object.create(ownerStore) as typeof ownerStore, {
      ackRemoteStop: (id: string) => {
        if (throwAckOnce) { throwAckOnce = false; throw new Error('injected write failure'); }
        return ackOrig(id);
      },
    });
    expect(await ackPendingRemoteStops({ holders: ownerHolders, store: writeFaultStore, ledgerPath: badLedger })).toEqual([]);
    expect(ownerStore.remoteStopState('w-write')).toBe('pending');
    const recoveredWrite = await ackPendingRemoteStops({ holders: ownerHolders, store: writeFaultStore, ledgerPath: badLedger });
    expect(recoveredWrite).toHaveLength(1);
    expect(recoveredWrite[0]?.outcome.alreadyEnded).toBe(true);
    expect(ownerStore.remoteStopState('w-write')).toBe('stopped');

    ownerBridge.spawnWorker({ workerId: 'w-owned', kind: 'inline-agent', goal: 'work', parent: 'p', fanout: 'sim', owner: 'session-A' }, () => {});
    const mismatch = await requestStop({ who: 'test:process-a', target: 'worker:w-owned', reason: 'hijack', requester: 'session-B' }, defaultStopDoors(), { ledgerPath: ledger });
    expect(mismatch.outcome).toEqual({ kind: 'worker', id: 'w-owned', stopped: false, alreadyEnded: false, refused: 'not-owner', reason: 'hijack' });
    expect(ownerStore.remoteStopState('w-owned')).toBeNull();
    expect(await ackPendingRemoteStops({ holders: ownerHolders, store: ownerStore, ledgerPath: ledger })).toEqual([]);
    expect(ownerStore.getWorker('w-owned')?.actualState).toBe('working');

    const emptyNexus = join(dir, 'empty-nexus');
    mkdirSync(emptyNexus, { recursive: true });
    process.env.ELANOUS_NEXUS_DIR = emptyNexus;
    setTestStateRoot(emptyNexus);
    const faultStore = Object.assign(Object.create(ownerStore) as typeof ownerStore, {
      getWorker: () => { throw new Error('local store read failure'); },
    });
    const faultBridge = new AgentWorkerBridge({ store: faultStore, tabs: ownerRegistry });
    setActiveAgentWorkerBridge(faultBridge);
    const localReadFail = await requestStop({ who: 'test:process-a', target: 'worker:w-owned', reason: 'fault check' }, defaultStopDoors(), { ledgerPath: ledger });
    expect(localReadFail.outcome).toEqual({ kind: 'worker', id: 'w-owned', stopped: false, alreadyEnded: false, refused: 'not-owner', reason: 'fault check' });

    setActiveAgentWorkerBridge(null);
    const missingNoStore = await requestStop({ who: 'test:process-a', target: 'worker:w-missing', reason: 'missing no store' }, defaultStopDoors(), { ledgerPath: ledger });
    expect(missingNoStore.outcome).toEqual({ kind: 'worker', id: 'w-missing', stopped: false, alreadyEnded: false, refused: 'not-found', reason: 'missing no store' });
  } finally {
    setActiveAgentWorkerBridge(prevBridge);
    setTestStateRoot(prevTestRoot);
    if (prevNexus === undefined) delete process.env.ELANOUS_NEXUS_DIR;
    else process.env.ELANOUS_NEXUS_DIR = prevNexus;
    ownerRegistry.dispose();
    ownerStore.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
