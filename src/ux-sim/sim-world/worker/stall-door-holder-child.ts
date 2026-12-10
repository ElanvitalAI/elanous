// WORKER-UNIFY-STALL-DOOR-ONE sim helper — a SEPARATE process that holds one beating subagent over a shared Nexus store and
// stays alive (the «another process owns it» boundary of STALL-DOOR-FOREIGN-PROCESS). argv: <db> <ready-file> <stop-file>.
import { appendFileSync, writeFileSync } from 'node:fs';
import { createUnifiedWorkerRegistry } from '../../../els/worker-registry.js';
import { AgentWorkerBridge } from '../../../nexus/worker-registry/agent-worker.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';

const [db, readyFile, stopFile] = process.argv.slice(2);
if (!db || !readyFile || !stopFile) throw new Error('usage: <db> <ready-file> <stop-file>');
const store = new WorkerRegistryStore(db);
const bridge = new AgentWorkerBridge({ store, tabs: createUnifiedWorkerRegistry({ store }) });
bridge.spawnWorker({ workerId: 'x-sub', kind: 'inline-agent', goal: 'work', parent: 'parent', fanout: 'sim' },
  (reason) => { appendFileSync(stopFile, `${reason ?? ''}\n`); });
bridge.recordToolEvent('x-sub', { name: 'bash', phase: 'start' });
writeFileSync(readyFile, String(process.pid));
const stayAlive = (): void => { setTimeout(stayAlive, 1_000); }; // until the scene kills this process
stayAlive();
