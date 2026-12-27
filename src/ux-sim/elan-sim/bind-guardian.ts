// Bind the real guardian pulse to an isolated, network-free simulation universe.
import { join } from 'node:path';
import hqDevice from '../worlds/fixtures/guardian-hq-memory.json';
import { fileMemory } from '../../judge-butler/memory.js';
import { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SUPERVISOR, type GuardianPorts, type GuardianView } from '../../guardian-agent/body.js';
import { runResidentPulse } from '../../guardian-agent/pulse.js';
import { MsgStore } from '../../msg/msg-store.js';
import { runOwnInboxPass } from '../../loop-agent/own-inbox-pass.js';
import { patrolStatePath, runResPatrolWith } from '../../res-policy/patrol-run.js';
import { readResourceLedger, recordResDecision, recordResourceObservations } from '../../resource-ledger/resource-ledger.js';
import type { ElanSimEvent, World } from './binder.js';

export function bindGuardian(stateRoot: string, defDir: string, world: World, emit: (event: Omit<ElanSimEvent, 'tick'>) => void) {
  const memory = fileMemory(stateRoot, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
  const stored = new Map<number, number>();
  const processes = [
    { pid: 101, ppid: 1, pgid: 101, stat: 'S', tty: '?', rssKb: 1_200_000, elapsedSec: 7 * 86_400,
      command: 'bun /opt/elanous/versions/0.4.8/node_modules/elanous/src/els/holder-main.ts --state-root /tmp/els-probe-101' },
    ...Array.from({ length: 6 }, (_, i) => ({ pid: 202 + i, ppid: 1, pgid: 202 + i, stat: 'S', tty: '?',
      rssKb: 400_000 - i * 1000, elapsedSec: 2 * 86_400, command: 'bun /opt/elanous/versions/0.4.8/node_modules/elanous/bin/elanous.mjs serve' })),
    { pid: 303, ppid: 1, pgid: 303, stat: 'S', tty: '?', rssKb: 80_000, elapsedSec: 120, command: 'bun elanous 0.4.28' },
  ];
  const post = (_key: string, to: string, body: string): number => {
    emit({ kind: 'mail', from: 'GUARDIAN', to, detail: body });
    return 1;
  };
  return async (now: Date) => {
    const view: GuardianView = { now, probes: [], procs: new Map(), registry: new Map(), ready: null, hands: null };
    const ports: GuardianPorts = { memory, kill: () => ({ killed: [], skipped: [] }), writeRoute: () => {}, post, audit: () => {} };
    const report = runResidentPulse({ stateRoot, defDir, now, clock: () => now.getTime(), memory, probes: () => [], fuelSnapshot: () => null,
      credentials: () => [], scanSecrets: () => [], refreshFuel: () => {}, supervisors: () => [], post,
      // Do not let the live inline sub runners inspect or signal the host. No child command is available in this universe.
      subLaunch: () => ({ dir: join(stateRoot, 'guardian-sim-jobs'), argvFor: () => null, budgetMs: 1, retryMax: 0 }),
      heavy: () => ({ view, ports, close: () => {} }), beat: () => {} });
    if (report.def !== 'agent.yaml') throw new Error(`guardian definition unavailable: ${report.def ?? 'unknown'}`);
    // The guardian's declared res-patrol graph uses the same patrol door, with all machine effects isolated here.
    const { swapUsedMb, swapTotalMb, memoryAvailablePercent } = world.measures;
    if (swapUsedMb !== undefined || swapTotalMb !== undefined || memoryAvailablePercent !== undefined) {
      if (swapUsedMb == null || swapTotalMb == null || memoryAvailablePercent == null || swapUsedMb < 0 || swapTotalMb <= 0 || swapUsedMb > swapTotalMb || memoryAvailablePercent < 0 || memoryAvailablePercent > 100 || ![swapUsedMb, swapTotalMb, memoryAvailablePercent].every(Number.isFinite))
        throw new Error('guardian memory measurements are incomplete or invalid');
      const ledger = join(stateRoot, 'resource-ledger', 'events.jsonl');
      const result = await runResPatrolWith({
        now: () => now, config: () => ({ mode: 'live' }), ledger: () => readResourceLedger(ledger),
        processTable: () => [...processes],
        localMemory: () => ({ swapUsedMb, swapTotalMb, memoryAvailablePercent }),
        localHost: () => typeof world.context.host === 'string' ? world.context.host : hqDevice.host, inflightDir: () => join(stateRoot, 'inflight'), alive: () => false,
        currentVersion: '0.4.28', staleProcessAgeSec: 3_600,
        recordObservations: events => {
          recordResourceObservations(events, ledger);
          const row = readResourceLedger(ledger).filter(event => event.event === 'hq-memory-observed').at(-1);
          if (row) emit({ kind: 'diagnosis', row: 'hq-memory-observed', from: 'GUARDIAN', detail: JSON.stringify(row) });
        },
        cloud: async () => [], credentials: async () => [], statePath: () => patrolStatePath(stateRoot),
        applyReap: async () => ({ ok: true, detail: 'no candidates' }), runVmCommand: () => ({ status: 1, output: 'disabled' }),
        recordDecision: (row, at) => recordResDecision(row, at, ledger),
        postCard: card => emit({ kind: 'card', from: 'GUARDIAN', to: card.to, detail: card.body }),
        longLivedSeats: () => [],
        killPid: pid => {
          const i = processes.findIndex(row => row.pid === pid);
          if (pid !== 101 || i < 0) return { ok: false, detail: 'not a live holder' };
          processes.splice(i, 1);
          world.measures.swapUsedMb = 1000;
          emit({ kind: 'acted', row: 'reclaim', from: 'GUARDIAN', detail: `reclaimed pid=${pid}` });
          return { ok: true, detail: 'reclaimed stale holder' };
        },
        migrateSeat: async () => ({ ok: false, detail: 'disabled' }),
      });
      if (result.outcome !== 'ok') throw new Error(`guardian res-patrol ${result.outcome}`);
    }
    // The guardian CLI follows its pulse with the same own-inbox pass. Incoming scene rows live only in this universe.
    if (world.inbox.length) {
      const store = new MsgStore(join(stateRoot, 'guardian-sim-mail.db'));
      try {
        const rows = world.inbox.map(m => {
          let id = stored.get(m.id);
          if (id === undefined) { id = store.post({ from: m.from, to: 'GUARDIAN', kind: m.kind ?? 'request', body: m.body }, { dedupe: false }).id; stored.set(m.id, id); }
          return { sceneId: m.id, id };
        });
        const inbox = await runOwnInboxPass({ stateRoot, address: 'GUARDIAN', l0: GUARDIAN_SUPERVISOR, store, now, receptor: false,
          voice: async () => { world.brainCalls += 1; throw new Error('guardian simulation has no voice answer'); } });
        if (inbox.failed.length || inbox.deferred) throw new Error('guardian inbox pass incomplete');
        for (const row of rows) {
          const ack = store.db.query('SELECT 1 FROM msg_message_acks WHERE message_id = ? AND recipient = ?').get(row.id, 'GUARDIAN');
          if (ack) {
            emit({ kind: 'acted', row: 'ack', from: 'GUARDIAN', detail: `seen mail ${row.sceneId}` });
            const index = world.inbox.findIndex(m => m.id === row.sceneId);
            if (index >= 0) world.inbox.splice(index, 1);
          }
        }
      } finally { store.close(); }
    }
    return report;
  };
}
