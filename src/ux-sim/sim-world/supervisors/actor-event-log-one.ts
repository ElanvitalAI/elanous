// ACTOR-EVENT-LOG-ONE — Canonical worker_watch actor event log with replay, world-ledger fold, pane-event and browser adapters, and context-bus isolation.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parseWorldPolicy } from '../../../browser-world/policy.js';
import { WorldBridge } from '../../../browser-world/bridge.js';
import { readContextBus } from '../../../context-bus/stream.js';
import { DesktopPaneEventStore } from '../../../desktop-overview/pane-events-host.js';
import { canReadWorkerRegistry, canWriteWorkerResource } from '../../../nexus/worker-registry/api.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { foldWorkerWatch } from '../../../nexus/worker-registry/world-fold.js';
import { busFile } from '../../../op-context-bus/bus.js';
import { readResourceLedger, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { bridgeScenario } from './actor-event-log-one-bridge.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ACTOR-EVENT-LOG-ONE',
    title: 'Canonical worker_watch actor event log with replay, world-ledger fold, pane-event and browser adapters, and context-bus isolation',
    async run(ctx) {
      const stateRoot = ctx.universeRoot;
      const dbPath = join(stateRoot, 'nexus', 'worker-registry.sqlite');
      const ledgerPath = resourceLedgerPath(stateRoot);
      let nowMs = Date.parse('2026-12-25T01:00:00.000Z');
      const clock = () => {
        nowMs += 1000;
        return new Date(nowMs);
      };

      const store = new WorkerRegistryStore(dbPath, clock, { worldLedgerPath: ledgerPath });
      const emptyStore = new WorkerRegistryStore(':memory:', clock);
      const paneStore = new DesktopPaneEventStore(4, join(stateRoot, 'msg', 'messages.db'), store);
      const bridge = new WorldBridge({
        configDir: join(ctx.universeRoot, 'config'), home: ctx.universeRoot, policy: parseWorldPolicy(),
        surface: 'desktop', now: clock, log: () => {},
        ports: { callTool: async () => ({ ok: false, text: 'unused' }), listTools: async () => null,
          runCli: async () => ({ ok: false, text: 'unused' }), runLocal: async () => ({ ok: false, text: 'unused' }) },
      });

      try {
        // E1: empty ledger edge checks (0 state change)
        const emptyFold = foldWorkerWatch([], clock());
        if (emptyFold.actors.length !== 0 || emptyStore.watchNext(0) !== undefined) {
          return simWorldFailure('empty ledger fold/read must be empty', 'empty ledger not empty');
        }
        let emptyCursorRejected = false;
        try { emptyStore.subscribeSince(1, () => {}); } catch { emptyCursorRejected = true; }
        if (!emptyCursorRejected) {
          return simWorldFailure('empty ledger subscribeSince(1) must reject', 'empty cursor accepted');
        }

        // 1. Five real events -> seq 1..5
        store.registerWorker({ id: 'actor-sim-1', kind: 'pane-agent', owner: 'TC', goal: 'sim actor', paneId: 'split-sim-1' });
        store.setActualState('actor-sim-1', 'working');

        const seqBeforePane = store.currentRevision();
        const paneAccepted = paneStore.apply({
          op: 'event', v: 1, ws: 'desktop', pane: 'split-sim-1', sid: 'sim-sid', seq: 1, at: nowMs,
          event: { kind: 'state', state: 'working', code: 'STALLED' },
        });
        const seqAfterPane = store.currentRevision();
        // Out-of-order / wrong-ws / malformed pane frames produce 0 log events
        const paneDup = paneStore.apply({
          op: 'event', v: 1, ws: 'desktop', pane: 'split-sim-1', sid: 'sim-sid', seq: 1, at: nowMs,
          event: { kind: 'state', state: 'working', code: 'WORKING' },
        });
        const paneBad = paneStore.apply({ bad: true });
        const seqAfterBadPane = store.currentRevision();
        if (!paneAccepted || paneDup || paneBad || seqAfterPane - seqBeforePane !== 1 || seqAfterBadPane !== seqAfterPane) {
          return simWorldFailure('one valid pane-event frame must produce exactly one log event', 'pane-event adapter count mismatch');
        }

        const receipt = bridge.recordAction({
          action: 'click', url: 'https://example.invalid', title: 'Sim', input: 'button',
          ok: true, result: 'clicked', ms: 12, actorId: 'actor-sim-1', run: 'sim-run',
        });
        const browserEvents = store.eventsSince(seqAfterPane);
        if (browserEvents.length !== 1 || browserEvents[0]?.eventId !== receipt.id || browserEvents[0]?.type !== 'tool') {
          return simWorldFailure('browser receipt must become one canonical tool event', 'browser receipt missing from worker_watch');
        }
        store.setActualState('actor-sim-1', 'done');

        const allSeqs = store.eventsSince(0).map((e) => e.seq);
        if (!isDeepStrictEqual(allSeqs, [1, 2, 3, 4, 5])) {
          return simWorldFailure(`expected seq [1,2,3,4,5], got ${JSON.stringify(allSeqs)}`, 'seq 1..5 mismatch');
        }

        // 2. Reconnect after seq 3 -> replays only 4 and 5
        const reconnected = new WorkerRegistryStore(dbPath, clock);
        const replayedSeqs: number[] = [];
        try {
          const detach = reconnected.subscribeSince(3, (event) => {
            replayedSeqs.push(event.seq);
          });
          detach();
        } finally {
          reconnected.close();
        }
        if (!isDeepStrictEqual(replayedSeqs, [4, 5])) {
          return simWorldFailure(`expected replay [4,5], got ${JSON.stringify(replayedSeqs)}`, 'reconnect replay mismatch');
        }

        // 3. World-ledger rows equal the log fold
        const judgeNow = new Date(nowMs + 1000);
        const ledgerView = foldWorld(readResourceLedger(ledgerPath), judgeNow);
        const logFoldView = store.foldWorldView(judgeNow);
        if (ledgerView.actors.length !== 2 || !isDeepStrictEqual(ledgerView.actors, logFoldView.actors)) {
          return simWorldFailure('world-ledger rows do not equal worker_watch fold', 'world ledger fold mismatch');
        }

        // 4. Context bus receives zero raw events
        const busPath = busFile(stateRoot);
        const busItems = existsSync(busPath) ? readContextBus(stateRoot) : [];
        if (busItems.length !== 0) {
          return simWorldFailure(`expected 0 raw context-bus events, got ${busItems.length}`, 'context bus received raw events');
        }

        // E1: missing id, bad cursor, unauthorized -> 0 state change with rejection reason
        const revBeforeEdges = store.currentRevision();
        const missingState = store.setActualState('missing-actor-id', 'working');
        let badCursorErr = '';
        try { store.subscribeSince(-1, () => {}); } catch (err) { badCursorErr = String(err); }
        let unauthorizedOwnerErr = '';
        try {
          store.registerWorker({ id: 'actor-sim-1', kind: 'pane-agent', owner: 'OTHER' });
        } catch (err) {
          unauthorizedOwnerErr = String(err);
        }
        const readAllowed = canReadWorkerRegistry('unauthorized-seat');
        const writeAllowed = canWriteWorkerResource('hq-control', 'other-seat', 'TC');
        if (
          missingState !== undefined ||
          !badCursorErr ||
          !unauthorizedOwnerErr ||
          readAllowed ||
          writeAllowed ||
          store.currentRevision() !== revBeforeEdges
        ) {
          return simWorldFailure('edge rejection mutated state or failed to reject', 'edge rejection failed');
        }

        ctx.recorder.event('simkit.metric', { tasks: 5, completed: 5, hints: 0, calls: 5, costUsd: 0, timeMs: 1 });
        ctx.recorder.event('actor-event-log-one', {
          seqs: allSeqs,
          replayed: replayedSeqs,
          worldActors: ledgerView.actors.length,
          paneEventsAdded: seqAfterPane - seqBeforePane,
          contextBusRawEvents: busItems.length,
        });
        return await bridgeScenario.run(ctx);
      } finally {
        emptyStore.close();
        store.close();
      }
    },
  },
];
