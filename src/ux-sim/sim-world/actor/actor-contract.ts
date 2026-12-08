import * as acp from '@agentclientprotocol/sdk';
import { mkdirSync, mkdtempSync, renameSync, rmdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { setImmediate as nextTurn, setTimeout as delay } from 'node:timers/promises';
import { ENV_EVENT_PANE } from '../../../agent-events/protocol.js';
import { runAcpServer } from '../../../acp/server.js';
import { debug } from '../../../debug/log.js';
import { __stopDesktopPaneEventHostForTest, desktopPaneEvents } from '../../../desktop-overview/pane-events-host.js';
import { loadActorContractPolicy, registerActorQuietly, releaseActorQuietly } from '../../../worker/actor-register.js';
import { PreviewTerminal, type PreviewTerminalOpts } from '../../../preview/terminal.js';
import { resetPtyControlIpcForTesting } from '../../../pty-shell/pty-control-ipc.js';
import { setPtyManifestDbPathForTesting } from '../../../pty-shell/pty-manifest.js';
import { readResourceLedger, recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { scopeEvents } from '../../../resource-ledger/world-discover.js';
import { anomaliesOf, foldWorld } from '../../../resource-ledger/world-registry.js';
import { localWorldHost } from '../../../resource-ledger/world-register.js';
import { createInProcessAcpBridge } from '../../../tui-client/acp-transport-local.js';
import { listAllPreviewTerminals, registerPreviewTerminalForWebTap, unregisterPreviewTerminalForWebTap } from '../../../web-terminal/preview-tap-registry.js';
import type { SimWorldScenario } from '../types.js';

class SyntheticTerminal extends PreviewTerminal {
  private running = false;

  constructor(cwd: string, private readonly onExit?: PreviewTerminalOpts['onExit']) {
    super({ cols: 80, rows: 24, cwd });
  }

  override get isAlive(): boolean { return this.running; }
  override start(): void { this.running = true; }
  override stop(): void {
    this.running = false;
    this.onExit?.(0);
    super.stop();
  }
}

async function until(condition: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = performance.now() + timeoutMs;
  while (!condition() && performance.now() < deadline) await delay(10);
  return condition();
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ACTOR-CONTRACT',
  title: 'Desktop terminal tiles report worker lifecycle and state through the world ledger',
  async run({ universeRoot, recorder }) {
    const root = mkdtempSync('/tmp/tile-worker-');
    const cwd = join(universeRoot, 'tile-worker');
    const path = resourceLedgerPath(root);
    const priorState = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = root;
    const bridge = createInProcessAcpBridge();
    const abort = new AbortController();
    const terminals: SyntheticTerminal[] = [];
    const warnings: unknown[] = [];
    const removeSink = debug.registerSink({
      name: 'desktop-tile-sim',
      emit(log) {
        if (log.category === 'world-registry' && log.event === 'auto-register-failed' && log.level === 'warn') warnings.push(log.data);
      },
    });
    const report = (seq: number, code: 'WORKING' | 'STALLED') => desktopPaneEvents().apply({
      op: 'event', v: 1, ws: 'desktop', pane: 'split-two', sid: 'tile-sim', seq, at: Date.now(),
      event: { kind: 'state', state: 'working', code },
    });
    const done = runAcpServer({
      extMethodAllowlist: ['terminal/spawn', 'terminal/destroy'],
      createWebTerminal(opts) {
        // A state frame can arrive while registration is still being deferred.
        if (opts.env?.[ENV_EVENT_PANE] === 'split-two') report(1, 'WORKING');
        const terminal = new SyntheticTerminal(opts.cwd, opts.onExit);
        terminals.push(terminal);
        return terminal;
      },
      transportFactory: async (connect) => {
        const close = async () => { try { await bridge.a.writable.close(); } catch { /* closed */ } };
        void Promise.resolve(connect({ readable: bridge.a.readable, writable: bridge.a.writable, peerId: 'tile-sim', close })).catch(() => {});
        return { kind: 'in-process', address: 'tile-sim://', close };
      },
      shutdownSignal: abort.signal,
    });
    const conn = acp.client({ name: 'tile-sim' }).connect(acp.ndJsonStream(bridge.b.writable, bridge.b.readable));
    const view = () => foldWorld(readResourceLedger(path), new Date());
    const gapMs = loadActorContractPolicy().gapMs;
    const timeoutMs = gapMs * 3;
    const legacy = new SyntheticTerminal(cwd);
    try {
      await conn.agent.request(acp.methods.agent.initialize, {
        protocolVersion: 1, clientCapabilities: { _meta: { elanous: { term: { terminalOutput: true } } } },
      });
      const sessionId = 'tile-session';
      const spawn = (terminalId: string, launcher?: string) =>
        conn.agent.request('terminal/spawn', { sessionId, terminalId, cwd, launcher });
      const spawned = [await spawn('split-one', 'codex'), await spawn('split-two')];
      await until(() => view().actors.length === 2, timeoutMs);
      const spawnHeartbeat = view().actors.find(a => a.id.startsWith('pane:desktop/split-two@'))?.heartbeatAt;
      const registered = view().actors.map(a => ({
        terminalId: a.id.split('@')[0], kind: a.kind, registered: a.registered, owner: Boolean(a.owner), purpose: a.purpose,
      }));
      const destroyed = await conn.agent.request('terminal/destroy', { sessionId, terminalId: 'split-one' });
      const offLines = () => readResourceLedger(path).filter(e => e.event === 'world-actor' && e.actor.declaredState === 'off' && e.actor.kind === 'pane');
      await until(() => offLines().length > 0, timeoutMs);
      const off = view().actors.find(a => a.id.startsWith('pane:desktop/split-one@'))?.declaredState;

      // Put an old-style live PTY in the preview registry without calling the spawn hook.
      legacy.start();
      registerPreviewTerminalForWebTap(legacy, sessionId, 'split-legacy', { terminalOutput: async () => true });
      const host = localWorldHost();
      const now = new Date().toISOString();
      const observations = listAllPreviewTerminals().filter(t => t.isAlive && t.terminalId === 'split-legacy').map(t => ({
        decl: { id: `pane:desktop/${t.terminalId}@${host}`, kind: 'pane' as const, mode: 'discover' as const, host },
        present: true,
      }));
      recordWorldEvents(scopeEvents(new Map(view().actors.map(a => [a.id, a])), 'desktop-sim', observations, null, [], host, now, 'tile-sim'), path);
      const anomalies = anomaliesOf(view()).filter(a => a.kind === 'unregistered').length;

      const worker = () => view().actors.find(a => a.id.startsWith('pane:desktop/split-two@'));
      const working = await until(() => worker()?.meta.state === 'working', timeoutMs);
      const workingHeartbeat = worker()?.heartbeatAt;
      report(2, 'STALLED');
      const stalled = await until(() => worker()?.meta.state === 'stalled', timeoutMs);
      const stalledWorker = worker();
      const beforeRepeats = readResourceLedger(path).length;
      for (const seq of [3, 4, 5]) report(seq, 'STALLED');
      await delay(gapMs + 10);

      const repeatedWrites = readResourceLedger(path).length - beforeRepeats;
      // A directory at the ledger filename exercises the real append error.
      const backup = path + '.backup';
      renameSync(path, backup);
      let failedWriteSpawn;
      try {
        mkdirSync(path);
        failedWriteSpawn = await spawn('split-write-failure');
        await until(() => warnings.length > 0, timeoutMs);
      } finally {
        rmdirSync(path);
        renameSync(backup, path);
      }

      const processId = `process:synthetic@${host}`;
      registerActorQuietly({ id: processId, kind: 'process', host, owner: 'test-owner', purpose: 'Synthetic process' }, 'actor-sim');
      const processLive = view().actors.find(actor => actor.id === processId)?.state;
      releaseActorQuietly(processId, 'actor-sim');
      const processOff = view().actors.find(actor => actor.id === processId)?.state;

      const facts = {
        processLive, processOff,
        spawned, registered, destroyed, off, offWrites: offLines().length, anomalies, working, stalled,
        initialGapHonored: Boolean(spawnHeartbeat && workingHeartbeat
          && Date.parse(workingHeartbeat) - Date.parse(spawnHeartbeat) >= gapMs),
        beatAdvanced: Boolean(workingHeartbeat && stalledWorker?.heartbeatAt && stalledWorker.heartbeatAt > workingHeartbeat),
        heartbeatSource: stalledWorker?.heartbeatSource,
        repeatedWrites, failedWriteSpawn, warnings: warnings.length,
      };
      recorder.event('desktop.tile-worker', facts);
      const expected = {
        processLive: 'live', processOff: 'off',
        spawned: [
          { sessionId: 'tile-session', terminalId: 'split-one', status: 'spawned' },
          { sessionId: 'tile-session', terminalId: 'split-two', status: 'spawned' },
        ],
        registered: [
          { terminalId: 'pane:desktop/split-one', kind: 'pane', registered: true, owner: true, purpose: 'codex · tile-worker' },
          { terminalId: 'pane:desktop/split-two', kind: 'pane', registered: true, owner: true, purpose: 'unknown · tile-worker' },
        ],
        destroyed: { destroyed: true, sessionId: 'tile-session', terminalId: 'split-one' },
        off: 'off', offWrites: 1, anomalies: 1, working: true, stalled: true,
        initialGapHonored: true, beatAdvanced: true, heartbeatSource: 'desktop-pane-events', repeatedWrites: 0,
        failedWriteSpawn: { sessionId: 'tile-session', terminalId: 'split-write-failure', status: 'spawned' },
        warnings: 1,
      };
      return JSON.stringify(facts) === JSON.stringify(expected)
        ? { ok: true } : { ok: false, diff: JSON.stringify({ expected, observed: facts }) };
    } finally {
      removeSink();
      unregisterPreviewTerminalForWebTap(legacy);
      legacy.stop();
      for (const terminal of terminals) {
        unregisterPreviewTerminalForWebTap(terminal);
        if (terminal.isAlive) terminal.stop();
      }
      abort.abort();
      try { await bridge.b.writable.close(); } catch { /* closed */ }
      await done;
      await nextTurn();
      resetPtyControlIpcForTesting();
      setPtyManifestDbPathForTesting(null);
      __stopDesktopPaneEventHostForTest();
      if (priorState === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = priorState;
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
