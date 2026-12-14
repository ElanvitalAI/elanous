// STALL-DOOR-CROSS-PROCESS-2 — A remote worker acknowledges a ledger stop request
// Drives real WorkerRegistryStore, AgentWorkerBridge, UnifiedWorkerRegistry, defaultStopDoors(), requestStop(),
// and ackPendingRemoteStops() inside ctx.universeRoot, covering:
//   1) remote stop on w1 owned by process-b -> pending row in ledger -> process-b acks stopped
//   2) injected ledger read failure -> fail-open recovery delivers pending stop and records stopped ack
//   3) injected ledger write failure (unwritable JSONL path + transient store ack failure) -> pending row & ack recover cleanly
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { defaultStopDoors, requestStop } from '../../../agent/stop-request.js';
import { createUnifiedWorkerRegistry } from '../../../els/worker-registry.js';
import { AgentWorkerBridge, bridgeHolder, getActiveAgentWorkerBridge, registryHolder, setActiveAgentWorkerBridge } from '../../../nexus/worker-registry/agent-worker.js';
import { getTestStateRoot, nexusRootDir, setTestStateRoot } from '../../../nexus/paths.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { ackPendingRemoteStops, type StallHolder } from '../../../worker/stall-door.js';
import type { SimWorldScenario } from '../types.js';

async function runTwoProcessCheck(dir: string, dbPath: string, ledgerPath: string): Promise<{ ok: true } | { ok: false; reason: string; diff: string }> {
  dir = mkdtempSync(join(dir, 'two-proc-'));
  const readyFile = join(dir, 'two-proc.ready');
  const stopFlag = join(dir, 'two-proc.stopped');
  const releaseFile = join(dir, 'two-proc.release');
  // A dedicated ledger makes both process writes observable without unrelated scene rows.
  ledgerPath = join(dir, 'two-proc-ledger.jsonl');
  const doneFile = join(dir, 'two-proc.done');
  const script = join(dir, 'two-proc-holder.ts');
  const storeUrl = pathToFileURL(resolve(import.meta.dir, '../../../nexus/worker-registry/store.ts')).href;
  const regUrl = pathToFileURL(resolve(import.meta.dir, '../../../els/worker-registry.ts')).href;
  const bridgeUrl = pathToFileURL(resolve(import.meta.dir, '../../../nexus/worker-registry/agent-worker.ts')).href;
  const stallUrl = pathToFileURL(resolve(import.meta.dir, '../../../worker/stall-door.ts')).href;
  writeFileSync(script, `
    import { existsSync, writeFileSync } from 'node:fs';
    import { createUnifiedWorkerRegistry } from ${JSON.stringify(regUrl)};
    import { AgentWorkerBridge, bridgeHolder, registryHolder } from ${JSON.stringify(bridgeUrl)};
    import { WorkerRegistryStore } from ${JSON.stringify(storeUrl)};
    import { ackPendingRemoteStops } from ${JSON.stringify(stallUrl)};
    const [dbPath, ledgerPath, readyFile, stopFlag, doneFile, releaseFile] = process.argv.slice(2);
    const store = new WorkerRegistryStore(dbPath);
    const tabs = createUnifiedWorkerRegistry({ store });
    const bridge = new AgentWorkerBridge({ store, tabs });
    const holders = [registryHolder(tabs), bridgeHolder(bridge)];
    bridge.spawnWorker({ workerId: 'w-proc', kind: 'inline-agent', goal: 'two-proc', parent: 'p', fanout: 'sim' },
      (reason) => { writeFileSync(stopFlag, reason ?? 'stopped'); });
    writeFileSync(readyFile, String(process.pid));
    const timer = setInterval(async () => {
      if (!existsSync(releaseFile) || existsSync(doneFile)) return;
      const acked = await ackPendingRemoteStops({ holders, store, ledgerPath });
      if (acked.length > 0 || store.remoteStopState('w-proc') === 'stopped') {
        clearInterval(timer);
        writeFileSync(doneFile, String(acked.length));
      }
    }, 25);
  `);
  const child = Bun.spawn([process.execPath, script, dbPath, ledgerPath, readyFile, stopFlag, doneFile, releaseFile], { stdout: 'ignore', stderr: 'pipe' });
  try {
    for (let i = 0; i < 200 && !existsSync(readyFile); i++) await new Promise((r) => setTimeout(r, 25));
    if (!existsSync(readyFile)) {
      child.kill();
      await child.exited;
      return { ok: false, reason: 'child holder did not become ready', diff: await new Response(child.stderr).text() };
    }
    if (Number(readFileSync(readyFile, 'utf8')) !== child.pid || child.pid === process.pid) return { ok: false, reason: 'holder is not a separate process', diff: readFileSync(readyFile, 'utf8') };
    const req = await requestStop({ who: 'sim:two-proc-requester', target: 'worker:w-proc', reason: 'cross-process live' }, defaultStopDoors(), { ledgerPath });
    if (req.outcome.reason !== 'pending' || req.outcome.stopped) return { ok: false, reason: 'two-proc requester did not receive pending', diff: JSON.stringify(req.outcome) };
    const pendingRows = readFileSync(ledgerPath, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    if (pendingRows.length !== 1 || pendingRows[0].target !== 'worker:w-proc' || pendingRows[0].stopped !== false) return { ok: false, reason: 'pending ledger row missing', diff: JSON.stringify(pendingRows) };
    writeFileSync(releaseFile, 'ack');
    for (let i = 0; i < 200 && !existsSync(doneFile); i++) await new Promise((r) => setTimeout(r, 25));
    if (!existsSync(doneFile) || !existsSync(stopFlag)) return { ok: false, reason: 'child holder did not ack remote stop', diff: JSON.stringify({ done: existsSync(doneFile), flag: existsSync(stopFlag) }) };
    const rows = readFileSync(ledgerPath, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    if (readFileSync(doneFile, 'utf8') !== '1' || readFileSync(stopFlag, 'utf8') !== 'cross-process live' || rows.length !== 2 || rows[1].target !== 'worker:w-proc' || rows[1].stopped !== true || rows[1].who !== 'sim:two-proc-requester') return { ok: false, reason: 'child did not append stopped acknowledgement to shared ledger', diff: JSON.stringify(rows) };
    return { ok: true };
  } finally { child.kill(); await child.exited; }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'STOP-DOOR-CROSS-PROCESS',
    title: 'A remote worker acknowledges a ledger stop request',
    async run(ctx) {
      const dir = join(ctx.universeRoot, `stop-xproc-${ctx.seed}-${ctx.engine}`);
      const nexusDir = join(dir, 'nexus');
      const ledgerPath = join(dir, 'stop-ledger.jsonl');
      const unwritableLedger = join(dir, 'unwritable-ledger');
      mkdirSync(nexusDir, { recursive: true });
      mkdirSync(unwritableLedger, { recursive: true });
      const prevNexus = process.env.ELANOUS_NEXUS_DIR;
      const prevTestRoot = getTestStateRoot() ?? null;
      const prevBridge = getActiveAgentWorkerBridge();
      process.env.ELANOUS_NEXUS_DIR = nexusDir;
      setTestStateRoot(nexusDir);

      let ownerStore: WorkerRegistryStore | null = null;
      let ownerRegistry: ReturnType<typeof createUnifiedWorkerRegistry> | null = null;
      try {
        const root = nexusRootDir();
        if (!root.startsWith(ctx.universeRoot) && root !== nexusDir) {
          return { ok: false, reason: 'unsafe nexus root for STOP-DOOR-CROSS-PROCESS', diff: root };
        }
        ownerStore = new WorkerRegistryStore(join(root, 'worker-registry.sqlite'));
        ownerRegistry = createUnifiedWorkerRegistry({ store: ownerStore });
        const ownerBridge = new AgentWorkerBridge({ store: ownerStore, tabs: ownerRegistry });
        const ownerHolders: StallHolder[] = [registryHolder(ownerRegistry), bridgeHolder(ownerBridge)];
        const stoppedReasons: string[] = [];

        const spawnRemote = (id: string) => {
          ownerBridge.spawnWorker({ workerId: id, kind: 'inline-agent', goal: 'remote work', parent: 'parent', fanout: 'sim' },
            (reason) => { stoppedReasons.push(`${id}:${reason ?? ''}`); });
        };

        // Process A holds no bridge -> sends remote stop to w1 owned by Process B.
        spawnRemote('w1');
        setActiveAgentWorkerBridge(null);

        const pending = await requestStop({ who: 'sim:process-a', target: 'worker:w1', reason: 'remote stop' }, defaultStopDoors(), { ledgerPath });
        const pendingState = ownerStore.remoteStopState('w1');
        if (pending.outcome.stopped || pending.outcome.refused !== 'not-owner' || pending.outcome.reason !== 'pending' || pendingState !== 'pending') {
          return { ok: false, reason: 'w1 remote stop did not record pending row', diff: JSON.stringify({ outcome: pending.outcome, pendingState }) };
        }
        const acked = await ackPendingRemoteStops({ holders: ownerHolders, store: ownerStore, ledgerPath });
        const ackedState = ownerStore.remoteStopState('w1');
        const rows = readFileSync(ledgerPath, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as { target: string; stopped: boolean; reason?: string });
        if (acked.length !== 1 || !acked[0]?.outcome.stopped || ackedState !== 'stopped' || ownerStore.getWorker('w1')?.actualState !== 'failed') {
          return { ok: false, reason: 'owning process did not record stopped ack for w1', diff: JSON.stringify({ acked, ackedState }) };
        }
        if (JSON.stringify(rows.map((r) => [r.target, r.stopped, r.reason])) !== JSON.stringify([['worker:w1', false, 'remote stop'], ['worker:w1', true, 'remote stop']])) {
          return { ok: false, reason: 'stop ledger did not record pending row followed by stopped ack', diff: JSON.stringify(rows) };
        }

        // Failure path 1: injected ledger read failure recovers and completes delivery + ack.
        spawnRemote('w-read');
        const pendingRead = await requestStop({ who: 'sim:process-a', target: 'worker:w-read', reason: 'read fault stop' }, defaultStopDoors(), { ledgerPath });
        let throwRead = true;
        const origPending = ownerStore.pendingRemoteStops.bind(ownerStore);
        const readFaultStore = Object.assign(Object.create(ownerStore) as typeof ownerStore, {
          pendingRemoteStops: () => {
            if (throwRead) { throwRead = false; throw new Error('injected ledger read failure'); }
            return origPending();
          },
        });
        const duringReadFault = await ackPendingRemoteStops({ holders: ownerHolders, store: readFaultStore, ledgerPath });
        const afterReadRecover = await ackPendingRemoteStops({ holders: ownerHolders, store: readFaultStore, ledgerPath });
        if (pendingRead.outcome.reason !== 'pending' || duringReadFault.length !== 0 || afterReadRecover.length !== 1 || ownerStore.remoteStopState('w-read') !== 'stopped') {
          return { ok: false, reason: 'ledger read failure did not recover cleanly', diff: JSON.stringify({ pendingRead: pendingRead.outcome, duringReadFault, afterReadRecover, state: ownerStore.remoteStopState('w-read') }) };
        }

        // Failure path 2: injected ledger write failures (unwritable stop-ledger.jsonl + transient ackRemoteStop write failure).
        spawnRemote('w-write');
        const pendingWrite = await requestStop({ who: 'sim:process-a', target: 'worker:w-write', reason: 'write fault stop' }, defaultStopDoors(), { ledgerPath: unwritableLedger });
        let throwAck = true;
        const origAck = ownerStore.ackRemoteStop.bind(ownerStore);
        const writeFaultStore = Object.assign(Object.create(ownerStore) as typeof ownerStore, {
          ackRemoteStop: (id: string) => {
            if (throwAck) { throwAck = false; throw new Error('injected ledger write failure'); }
            return origAck(id);
          },
        });
        const duringWriteFault = await ackPendingRemoteStops({ holders: ownerHolders, store: writeFaultStore, ledgerPath: unwritableLedger });
        const afterWriteRecover = await ackPendingRemoteStops({ holders: ownerHolders, store: writeFaultStore, ledgerPath: unwritableLedger });
        if (pendingWrite.outcome.reason !== 'pending' || duringWriteFault.length !== 0 || afterWriteRecover.length !== 1 || !afterWriteRecover[0]?.outcome.alreadyEnded || ownerStore.remoteStopState('w-write') !== 'stopped') {
          return { ok: false, reason: 'ledger write failure did not preserve pending row or complete ack', diff: JSON.stringify({ pendingWrite: pendingWrite.outcome, duringWriteFault, afterWriteRecover, state: ownerStore.remoteStopState('w-write') }) };
        }

        // Security/ownership parity: a requester mismatch on an owned worker must refuse without enqueueing a remote stop.
        ownerBridge.spawnWorker({ workerId: 'w-owned', kind: 'inline-agent', goal: 'owned', parent: 'p', fanout: 'sim', owner: 'session-A' },
          (reason) => { stoppedReasons.push(`w-owned:${reason ?? ''}`); });
        const mismatch = await requestStop({ who: 'sim:process-a', target: 'worker:w-owned', reason: 'wrong owner', requester: 'session-B' }, defaultStopDoors(), { ledgerPath });
        if (mismatch.outcome.stopped || mismatch.outcome.refused !== 'not-owner' || mismatch.outcome.reason === 'pending' || ownerStore.remoteStopState('w-owned') !== null || ownerStore.getWorker('w-owned')?.actualState !== 'working') {
          return { ok: false, reason: 'requester mismatch bypassed into remote stop queue', diff: JSON.stringify({ mismatch: mismatch.outcome, remoteState: ownerStore.remoteStopState('w-owned') }) };
        }

        // True two-process isolation: separate child OS process owns w-proc over the shared SQLite DB.
        const twoProc = await runTwoProcessCheck(dir, join(root, 'worker-registry.sqlite'), ledgerPath);
        if (!twoProc.ok) return twoProc;

        // Local store read failure with no shared DB on disk still answers fail-open (never throws).
        const emptyNexus = join(dir, 'empty-nexus');
        mkdirSync(emptyNexus, { recursive: true });
        process.env.ELANOUS_NEXUS_DIR = emptyNexus;
        setTestStateRoot(emptyNexus);
        const faultStore = Object.assign(Object.create(ownerStore) as typeof ownerStore, {
          getWorker: () => { throw new Error('local store read failure'); },
        });
        setActiveAgentWorkerBridge(new AgentWorkerBridge({ store: faultStore, tabs: ownerRegistry }));
        const localFail = await requestStop({ who: 'sim:process-a', target: 'worker:w-owned', reason: 'read fail no shared' }, defaultStopDoors(), { ledgerPath });
        if (localFail.outcome.stopped || localFail.outcome.refused !== 'not-owner') {
          return { ok: false, reason: 'local read failure without shared store did not fail open', diff: JSON.stringify(localFail.outcome) };
        }

        // Neither local bridge/holders nor shared store: missing worker must answer not-found.
        setActiveAgentWorkerBridge(null);
        const missingNoStore = await requestStop({ who: 'sim:process-a', target: 'worker:w-missing', reason: 'missing no store' }, defaultStopDoors(), { ledgerPath });
        if (missingNoStore.outcome.stopped || missingNoStore.outcome.refused !== 'not-found') {
          return { ok: false, reason: 'missing worker with no store did not answer not-found', diff: JSON.stringify(missingNoStore.outcome) };
        }

        ctx.recorder.event('stop-door-cross-process', {
          w1: { pendingReason: pending.outcome.reason, ackedStopped: acked[0]?.outcome.stopped, remoteState: ackedState },
          readFault: { pendingReason: pendingRead.outcome.reason, recovered: afterReadRecover.length, remoteState: ownerStore.remoteStopState('w-read') },
          writeFault: { pendingReason: pendingWrite.outcome.reason, recovered: afterWriteRecover.length, remoteState: ownerStore.remoteStopState('w-write') },
          ownerMismatchRefused: mismatch.outcome.refused,
          twoProcOk: true,
          localFailNoShared: localFail.outcome.refused,
          missingNoStoreRefused: missingNoStore.outcome.refused,
          stoppedReasons,
        });
        return { ok: true };
      } finally {
        setActiveAgentWorkerBridge(prevBridge);
        setTestStateRoot(prevTestRoot);
        if (prevNexus === undefined) delete process.env.ELANOUS_NEXUS_DIR;
        else process.env.ELANOUS_NEXUS_DIR = prevNexus;
        try { ownerRegistry?.dispose(); } catch { /* disposed */ }
        try { ownerStore?.close(); } catch { /* closed */ }
      }
    },
  },
];
