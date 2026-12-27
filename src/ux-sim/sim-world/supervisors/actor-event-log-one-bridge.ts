// Exercise the shipped bridge, in addition to every existing ACTOR-EVENT-LOG-ONE check.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { WorldBridge, type WorldPorts } from '../../../browser-world/bridge.js';
import { parseWorldPolicy } from '../../../browser-world/policy.js';
import { readContextBus } from '../../../context-bus/stream.js';
import { DesktopPaneEventStore } from '../../../desktop-overview/pane-events-host.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { busFile } from '../../../op-context-bus/bus.js';
import { readResourceLedger, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const bridgeScenario: SimWorldScenario = {
  id: 'BRIDGE-ACTOR-EVENT-LOG-ONE',
  title: 'Ordinary browser receipts reach the canonical actor event log',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'bridge-case');
    const ledgerPath = resourceLedgerPath(root);
    const oldRoot = getTestStateRoot();
    const oldState = process.env.ELANOUS_STATE_DIR;
    const oldConfig = getElanousConfigDirOverride();
    const oldConfigSource = getElanousConfigDirOverrideSource();
    setElanousConfigDir(root);
    setTestStateRoot(root);
    process.env.ELANOUS_STATE_DIR = root;
    const now = () => new Date('2026-12-25T01:00:00.000Z');
    const dbPath = join(root, 'nexus', 'worker-registry.sqlite');
    const store = new WorkerRegistryStore(dbPath, now, { worldLedgerPath: ledgerPath });
    try {
      const panes = new DesktopPaneEventStore(4, join(root, 'msg', 'messages.db'), store);
      const bridge = new WorldBridge({ policy: parseWorldPolicy(), configDir: join(root, 'config'), home: root,
        surface: 'desktop', ports: {} as WorldPorts, now, log: () => {} });
      store.registerWorker({ id: 'actor-bridge-1', kind: 'pane-agent', owner: 'TC', paneId: 'split-bridge-1' });
      store.setActualState('actor-bridge-1', 'working');
      const before = store.currentRevision();
      const accepted = panes.apply({ op: 'event', v: 1, ws: 'desktop', pane: 'split-bridge-1', sid: 'sid', seq: 1,
        at: now().getTime(), event: { kind: 'state', state: 'working', code: 'STALLED' } });
      if (!accepted || store.currentRevision() - before !== 1)
        return simWorldFailure('one pane frame must produce exactly one event', 'pane event count mismatch');
      const receipt = bridge.recordAction({ action: 'click', url: 'https://example.invalid', title: 'Sim', input: 'button',
        ok: true, result: 'clicked', ms: 12, run: 'run-1', actorId: 'actor-bridge-1' });
      store.setActualState('actor-bridge-1', 'done');
      const events = store.eventsSince(0);
      if (!isDeepStrictEqual(events.map(e => e.seq), [1, 2, 3, 4, 5]))
        return simWorldFailure(`expected seq [1,2,3,4,5], got ${JSON.stringify(events.map(e => e.seq))}`, 'bridge event sequence mismatch');
      if (events[3]?.eventId !== receipt.id || events[3]?.workerId !== 'actor-bridge-1' || events[3]?.type !== 'tool')
        return simWorldFailure('bridge receipt must be event 4 for the actor', 'bridge receipt adapter mismatch');
      const reconnected = new WorkerRegistryStore(dbPath, now);
      const replay: number[] = [];
      try { const detach = reconnected.subscribeSince(3, e => replay.push(e.seq)); detach(); } finally { reconnected.close(); }
      if (!isDeepStrictEqual(replay, [4, 5]))
        return simWorldFailure(`expected replay [4,5], got ${JSON.stringify(replay)}`, 'bridge replay mismatch');
      const rows = foldWorld(readResourceLedger(ledgerPath), now()).actors;
      const folded = store.foldWorldView(now()).actors;
      if (rows.length !== 2 || !isDeepStrictEqual(rows, folded))
        return simWorldFailure(`world ledger rows must equal the canonical log fold: ${JSON.stringify(rows)} vs ${JSON.stringify(folded)} at ${ledgerPath}`, 'bridge world ledger mismatch');
      const bus = existsSync(busFile(root)) ? readContextBus(root) : [];
      if (bus.length !== 0) return simWorldFailure('expected 0 context bus raw events', 'bridge leaked context events');
      ctx.recorder.event('promise-kept-actor-event-log-one', { seqs: [1, 2, 3, 4, 5], replay, worldActors: rows.length,
        paneEventsAdded: 1, contextBusRawEvents: bus.length });
      return { ok: true };
    } finally {
      store.close();
      setTestStateRoot(oldRoot ?? null);
      if (oldConfig) setElanousConfigDir(oldConfig, oldConfigSource);
      else resetElanousConfigDir();
      if (oldState === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = oldState;
    }
  },
};
