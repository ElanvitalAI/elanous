import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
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

test('STALL-DOOR-CROSS-PROCESS-2: defaultStopDoors keeps pending and retries queue/ACK faults despite ledger write failures', async () => {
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

test('remote request is pending before a different owner process stops and acknowledges it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'stall-door-real-process-'));
  const ledger = join(dir, 'stop.jsonl');
  mkdirSync(join(dir, 'nexus'), { recursive: true });
  const ready = join(dir, 'ready');
  const proceed = join(dir, 'proceed');
  const result = join(dir, 'result');
  const previousRoot = getTestStateRoot() ?? null;
  const previousBridge = getActiveAgentWorkerBridge();
  const script = `
    import { existsSync, renameSync, writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    import { setTestStateRoot } from './src/nexus/paths.js';
    import { WorkerRegistryStore } from './src/nexus/worker-registry/store.js';
    import { createUnifiedWorkerRegistry } from './src/els/worker-registry.js';
    import { AgentWorkerBridge, registryHolder, bridgeHolder } from './src/nexus/worker-registry/agent-worker.js';
    import { ackPendingRemoteStops } from './src/worker/stall-door.js';
    const dir = process.env.SCENE_DIR;
    const signal = (name, value) => { const path = join(dir, name); writeFileSync(path + '.tmp', value); renameSync(path + '.tmp', path); };
    setTestStateRoot(dir);
    const store = new WorkerRegistryStore(join(dir, 'nexus', 'worker-registry.sqlite'));
    const registry = createUnifiedWorkerRegistry({ store });
    const bridge = new AgentWorkerBridge({ store, tabs: registry });
    let ticks = 0, stopCalls = 0;
    const work = setInterval(() => { ticks++; }, 5);
    bridge.spawnWorker({ workerId: 'w-cross', kind: 'inline-agent', goal: 'work', parent: 'p', fanout: 'sim' }, () => { stopCalls++; clearInterval(work); });
    while (ticks < 2) await Bun.sleep(5);
    signal('ready', JSON.stringify({ pid: process.pid, ticks, stopCalls }));
    const deadline = Date.now() + 10000;
    while (!existsSync(join(dir, 'proceed'))) {
      if (Date.now() > deadline) throw new Error('timed out waiting for requester');
      await Bun.sleep(10);
    }
    const before = { ticks, stopCalls };
    const ack = await ackPendingRemoteStops({ holders: [registryHolder(registry), bridgeHolder(bridge)], store, ledgerPath: join(dir, 'stop.jsonl') });
    const ticksAtAck = ticks;
    await Bun.sleep(40);
    signal('result', JSON.stringify({ pid: process.pid, ack, state: store.remoteStopState('w-cross'), before, ticksAtAck, ticksAfter: ticks, stopCalls }));
    clearInterval(work);
    registry.dispose(); store.close();
  `;
  const child = spawn(process.execPath, ['-e', script], { cwd: process.cwd(), env: { ...process.env, SCENE_DIR: dir }, stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  child.stderr!.on('data', (chunk) => { stderr += chunk.toString(); });
  const exited = new Promise<{ code: number | null; signal: string | null }>((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });
  const waitFor = async (path: string) => {
    const deadline = Date.now() + 10000;
    while (!existsSync(path)) {
      if (child.exitCode !== null || child.signalCode !== null) throw new Error(`owner exited: ${stderr}`);
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${path}: ${stderr}`);
      await Bun.sleep(10);
    }
  };
  try {
    await waitFor(ready);
    const readyState = JSON.parse(readFileSync(ready, 'utf8'));
    expect(readyState.pid).not.toBe(process.pid);
    expect(readyState.ticks).toBeGreaterThanOrEqual(2);
    expect(readyState.stopCalls).toBe(0);
    setTestStateRoot(dir);
    setActiveAgentWorkerBridge(null);
    const pending = await requestStop({ who: 'test:requester', target: 'worker:w-cross', reason: 'cross-process stop' }, defaultStopDoors(), { ledgerPath: ledger });
    expect(pending.outcome).toMatchObject({ stopped: false, refused: 'not-owner', reason: 'pending' });
    const store = new WorkerRegistryStore(join(dir, 'nexus', 'worker-registry.sqlite'));
    try { expect(store.remoteStopState('w-cross')).toBe('pending'); } finally { store.close(); }
    expect(readFileSync(ledger, 'utf8').trim().split('\n').map((line) => JSON.parse(line).stopped)).toEqual([false]);
    writeFileSync(proceed, 'go');
    await waitFor(result);
    const owner = JSON.parse(readFileSync(result, 'utf8'));
    expect(owner.pid).not.toBe(process.pid);
    expect(owner.before.ticks).toBeGreaterThanOrEqual(readyState.ticks);
    expect(owner.before.stopCalls).toBe(0);
    expect(owner.stopCalls).toBe(1);
    expect(owner.ticksAfter).toBe(owner.ticksAtAck);
    expect(owner.state).toBe('stopped');
    expect(owner.ack).toHaveLength(1);
    expect(owner.ack[0].outcome.stopped).toBe(true);
    const rows = readFileSync(ledger, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    expect(rows.map((row) => [row.who, row.target, row.reason, row.stopped])).toEqual([
      ['test:requester', 'worker:w-cross', 'cross-process stop', false],
      ['test:requester', 'worker:w-cross', 'cross-process stop', true],
    ]);
    expect(await exited).toEqual({ code: 0, signal: null });
  } finally {
    setActiveAgentWorkerBridge(previousBridge);
    setTestStateRoot(previousRoot);
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited.catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
}, 20000);

test('owner process retries queue and ack failures; ledger failure does not block later requests', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'stall-door-owner-faults-'));
  const db = join(dir, 'workers.sqlite');
  const ledger = join(dir, 'stop.jsonl');
  const badLedger = join(dir, 'ledger-is-directory');
  mkdirSync(badLedger);
  const script = `
    import { existsSync, renameSync, writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    import { WorkerRegistryStore } from './src/nexus/worker-registry/store.js';
    import { ackPendingRemoteStops } from './src/worker/stall-door.js';
    const dir = process.env.SCENE_DIR;
    const signal = (name, value) => { const path = join(dir, name); writeFileSync(path + '.tmp', value); renameSync(path + '.tmp', path); };
    const store = new WorkerRegistryStore(join(dir, 'workers.sqlite'));
    for (const id of ['store-fault', 'batch-next', 'ledger-fault', 'ledger-recovered']) store.registerWorker({ id, kind: 'script' });
    const stops = [];
    const holder = { owns: id => !stops.includes(id), stop: id => { stops.push(id); store.setActualState(id, 'failed'); return true; } };
    signal('ready', String(process.pid));
    const deadline = Date.now() + 10000;
    while (!existsSync(join(dir, 'proceed'))) { if (Date.now() > deadline) throw Error('requester timeout'); await Bun.sleep(10); }
    const base = { getWorker: store.getWorker.bind(store), pendingRemoteStops: store.pendingRemoteStops.bind(store), ackRemoteStop: store.ackRemoteStop.bind(store) };
    let readFaults = 0;
    const readFault = { ...base, pendingRemoteStops: () => { readFaults++; throw Error('injected pendingRemoteStops read'); } };
    const readResult = await ackPendingRemoteStops({ holders: [holder], store: readFault, ledgerPath: join(dir, 'stop.jsonl') });
    const afterRead = { result: readResult, state: store.remoteStopState('store-fault'), stops: [...stops], readFaults };
    // Process two requests in the same batch; only the first ACK write fails.
    let ackFaults = 0;
    const writeFault = { ...base, pendingRemoteStops: () => { const pending = base.pendingRemoteStops(); return ['store-fault', 'batch-next'].map(id => pending.find(r => r.workerId === id)).filter(Boolean); }, ackRemoteStop: (...args) => { if (args[0] === 'store-fault') { ackFaults++; throw Error('injected ackRemoteStop write'); } return base.ackRemoteStop(...args); } };
    const writeResult = await ackPendingRemoteStops({ holders: [holder], store: writeFault, ledgerPath: join(dir, 'stop.jsonl') });
    const afterWrite = { result: writeResult, state: store.remoteStopState('store-fault'), worker: store.getWorker('store-fault').actualState, nextState: store.remoteStopState('batch-next'), stops: [...stops], ackFaults };
    const only = id => ({ ...base, pendingRemoteStops: () => base.pendingRemoteStops().filter(r => r.workerId === id) });
    const recovered = await ackPendingRemoteStops({ holders: [holder], store: only('store-fault'), ledgerPath: join(dir, 'stop.jsonl') });
    const ledgerFailure = await ackPendingRemoteStops({ holders: [holder], store: only('ledger-fault'), ledgerPath: join(dir, 'ledger-is-directory') });
    const laterRequest = await ackPendingRemoteStops({ holders: [holder], store: only('ledger-recovered'), ledgerPath: join(dir, 'stop.jsonl') });
    signal('result', JSON.stringify({ pid: process.pid, afterRead, afterWrite, recovered, ledgerFailure, laterRequest, states: ['store-fault', 'batch-next', 'ledger-fault', 'ledger-recovered'].map(id => store.remoteStopState(id)), stops }));
    store.close();
  `;
  const child = spawn(process.execPath, ['-e', script], { cwd: process.cwd(), env: { ...process.env, SCENE_DIR: dir }, stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  child.stderr!.on('data', (chunk) => { stderr += chunk.toString(); });
  const exited = new Promise<{ code: number | null; signal: string | null }>((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });
  const waitFor = async (name: string) => {
    const deadline = Date.now() + 10000;
    while (!existsSync(join(dir, name))) {
      if (child.exitCode !== null || child.signalCode !== null) throw new Error(`owner exited: ${stderr}`);
      if (Date.now() > deadline) throw new Error(`timeout waiting for ${name}: ${stderr}`);
      await Bun.sleep(10);
    }
  };
  try {
    await waitFor('ready');
    expect(Number(readFileSync(join(dir, 'ready'), 'utf8'))).not.toBe(process.pid);
    const requester = new WorkerRegistryStore(db);
    try {
      for (const id of ['store-fault', 'batch-next', 'ledger-fault', 'ledger-recovered']) {
        expect(requester.enqueueRemoteStop(id, 'test:requester', `stop ${id}`)?.state).toBe('pending');
      }
    } finally { requester.close(); }
    writeFileSync(join(dir, 'proceed'), 'go');
    await waitFor('result');
    const r = JSON.parse(readFileSync(join(dir, 'result'), 'utf8'));
    expect(r.pid).not.toBe(process.pid);
    expect(r.afterRead).toEqual({ result: [], state: 'pending', stops: [], readFaults: 1 });
    expect(r.afterWrite.state).toBe('pending');
    expect(r.afterWrite.worker).toBe('failed');
    expect(r.afterWrite.nextState).toBe('stopped');
    expect(r.afterWrite.stops).toEqual(['store-fault', 'batch-next']);
    expect(r.afterWrite.ackFaults).toBe(1);
    expect(r.afterWrite.result).toHaveLength(1);
    expect(r.afterWrite.result[0].row.target).toBe('worker:batch-next');
    expect(r.afterWrite.result[0].outcome.stopped).toBe(true);
    expect(r.recovered).toHaveLength(1);
    expect(r.recovered[0].outcome.alreadyEnded).toBe(true);
    expect(r.ledgerFailure).toHaveLength(1);
    expect(r.ledgerFailure[0].outcome.stopped).toBe(true);
    // A later request succeeds; the failed append itself is not replayed or recovered.
    expect(r.laterRequest).toHaveLength(1);
    expect(r.laterRequest[0].outcome.stopped).toBe(true);
    expect(r.states).toEqual(['stopped', 'stopped', 'stopped', 'stopped']);
    expect(r.stops).toEqual(['store-fault', 'batch-next', 'ledger-fault', 'ledger-recovered']);
    const rows = readFileSync(ledger, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    expect(rows.map((row) => [row.target, row.stopped, row.alreadyEnded])).toEqual([
      ['worker:store-fault', true, false],
      ['worker:batch-next', true, false],
      ['worker:store-fault', false, true],
      ['worker:ledger-recovered', true, false],
    ]);
    expect(await exited).toEqual({ code: 0, signal: null });
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited.catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
}, 20000);
