import { closeSync, openSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConnection } from 'node:net';
import { createAgentEventEmitter } from '../../../agent-events/emit.js';
import { CompanionHub } from '../../../browser-companion/hub.js';
import { createCompanion, ExtSocket, fakeChrome, POLICY, waitFor } from '../../../browser-companion/companion-scene-fixture.js';
import { __stopDesktopPaneEventHostForTest, desktopPaneEventSocketPath } from '../../../desktop-overview/pane-events-host.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { readResourceLedger, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { callCompanion, setCompanionToolDeps } from '../../../tool-runtime/companion-browser-runtimes.js';
import { findPreviewTerminalsById } from '../../../web-terminal/preview-tap-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { readHubDiscovery } from '../../../browser-companion/discovery.js';
import { effectiveInstanceRoot } from '../../../instance/resolve.js';
import { spawnElanous } from '../../../instance/spawn-elanous.js';
import { runNexus, type RunNexusHandle } from '../../../nexus/index.js';
import { simkitPorts } from '../../simkit/isolation.js';

const inProcessScene: SimWorldScenario = {
  id: 'CORE-FINDINGS-BROWSER-WORLD-2', title: 'Desktop pane and browser events reach both ledgers',
  async run(ctx) {
    const state = join(ctx.universeRoot, 'state');
    mkdirSync(state, { recursive: true });
    // Unix socket paths have a length limit. Give each parallel runner its own short alias,
    // pointing into the SimKit universe instead of the process-wide fallback socket.
    const alias = mkdtempSync(join(tmpdir(), 'bw-'));
    const root = join(alias, 'state');
    symlinkSync(state, root, 'dir');
    const oldRoot = getTestStateRoot(), oldState = process.env.ELANOUS_STATE_DIR, oldHome = process.env.HOME;
    const oldConfig = getElanousConfigDirOverride(), oldSource = getElanousConfigDirOverrideSource();
    setTestStateRoot(root); setElanousConfigDir(root); process.env.ELANOUS_STATE_DIR = root; process.env.HOME = root;
    let nexus: Awaited<ReturnType<typeof runNexus>> | undefined;
    let pane = '';
    let hub: CompanionHub | undefined;
    let ext: ReturnType<typeof createCompanion> | undefined;
    try {
      nexus = await runNexus({ detachForTesting: true, skipHttpServer: false, skipRuntimeApi: false,
        noAuth: true, httpStartPort: 51000 + Math.floor(Math.random() * 1000), skipSupervisor: true, mcpEnabled: false,
        skipRestoreFromPending: true, skipEnvMigration: true, registerDaemonTab: false,
        registerSettingsTab: false, skipPushcutChannel: true, skipPwaChannel: true,
        skipTelegramChannel: true, skipDiscordChannel: true, skipTerminalChannel: true,
        skipIntentPrediction: true, warmCapturedEnvForTesting: () => {}, doctorContractKick: { configDir: root, spawnDetached: async () => {} },
        cleanGhostTailscaleServeFn: async () => {}, toolCwd: root });
      if (!nexus?.httpServer) return simWorldFailure('daemon HTTP must start', 'daemon not started');
      const response = await fetch(`${nexus.httpServer.url}/v1/desktop/overview/pane`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ launcher: 'shell' }),
      });
      if (!response.ok) return simWorldFailure('daemon must spawn pane', `pane HTTP ${response.status}: ${await response.text()}`);
      pane = (await response.json() as { terminalId: string }).terminalId;
      const socketPath = desktopPaneEventSocketPath(root);
      const deadline = Date.now() + 3000;
      let listening = false;
      while (!listening && Date.now() < deadline) {
        listening = await new Promise<boolean>((resolve) => {
          const socket = createConnection(socketPath);
          socket.once('connect', () => { socket.destroy(); resolve(true); });
          socket.once('error', () => { socket.destroy(); resolve(false); });
        });
        if (!listening) await new Promise(resolve => setTimeout(resolve, 20));
      }
      if (!listening) return simWorldFailure('pane socket must listen', 'pane socket unavailable');
      const emitter = createAgentEventEmitter({ ws: 'desktop', pane, socketPath });
      emitter.state('working');
      await emitter.flush();

      hub = new CompanionHub({ home: root, port: 0, log: () => {} });
      const { port, code } = hub.start();
      const fake = fakeChrome([{ id: 7, url: 'https://example.invalid/', title: 'Sim', groupId: -1, windowId: 1, active: true }]);
      ext = createCompanion({ chrome: fake.chrome, WebSocketImpl: ExtSocket, policy: { ...POLICY, port }, browserName: 'Chrome', version: '0.4.6' });
      await ext.connect(code); await waitFor(() => ext!.status().paired);
      if (!(await ext.share(7)).ok) return simWorldFailure('fake browser tab must be shared', 'share failed');
      setCompanionToolDeps({ home: () => root });
      const result = await callCompanion('companion_browser_click', { selector: '#submit', runId: 'run-1', actorId: 'browser-sim' });
      if (result.ok !== true) return simWorldFailure('browser click must succeed', `click failed: ${JSON.stringify(result)}`);
      const store = new WorkerRegistryStore(join(root, 'nexus', 'worker-registry.sqlite'));
      try {
        const events = store.eventsSince(0);
        const rows = readResourceLedger(resourceLedgerPath(root));
        const c1Assertion =
          events.some(e => e.workerId === `pane:desktop/${pane}` && e.type === 'state') &&
          events.some(e => e.workerId === 'browser-sim' && e.type === 'tool') &&
          rows.some(e => e.event === 'world-actor' && e.actor.id === `pane:desktop/${pane}`) &&
          rows.some(e => e.event === 'world-actor' && e.actor.id === 'browser-sim');
        if (!c1Assertion) return simWorldFailure('C1: pane and browser events must reach worker_watch and world ledger', JSON.stringify({ events, rows }));
        ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0, calls: 2, costUsd: 0, timeMs: 1 });
        return { ok: true };
      } finally { store.close(); }
    } finally {
      ext?.disconnect(); hub?.stop(); setCompanionToolDeps(null);
      if (pane) for (const { pt } of findPreviewTerminalsById(pane)) pt.stop();
      await nexus?.release();
      __stopDesktopPaneEventHostForTest(); setTestStateRoot(oldRoot ?? null);
      if (oldConfig) setElanousConfigDir(oldConfig, oldSource); else resetElanousConfigDir();
      if (oldState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldState;
      if (oldHome === undefined) delete process.env.HOME; else process.env.HOME = oldHome;
      rmSync(alias, { recursive: true, force: true });
    }
  },
};

const serviceScene: SimWorldScenario = {
  id: 'CORE-FINDINGS-BROWSER-WORLD-2',
  title: 'Daemon pane frames and browser service receipts reach actor ledgers',
  async run(ctx) {
    const rootFd = openSync(ctx.universeRoot, 'r');
    const root = join(process.platform === 'linux' ? `/proc/self/fd/${rootFd}` : ctx.universeRoot, 'actor-ledgers');
    const realRoot = join(ctx.universeRoot, 'actor-ledgers');
    const oldRoot = getTestStateRoot();
    const oldConfig = getElanousConfigDirOverride();
    const oldSource = getElanousConfigDirOverrideSource();
    const oldState = process.env.ELANOUS_STATE_DIR;
    setElanousConfigDir(root);
    setTestStateRoot(root);
    process.env.ELANOUS_STATE_DIR = root;
    let nexus: RunNexusHandle | undefined;
    let terminalId: string | undefined;
    let store: WorkerRegistryStore | undefined;
    let hub: ChildProcess | undefined;
    let extension: WebSocket | undefined;
    try {
      nexus = await runNexus({ detachForTesting: true, skipHttpServer: false, skipRuntimeApi: false,
        noAuth: true, httpStartPort: simkitPorts()[(ctx.seed - 1) * 2 + (ctx.engine === 'graph' ? 1 : 0)]!, skipSupervisor: true, mcpEnabled: false,
        skipRestoreFromPending: true, skipEnvMigration: true, registerDaemonTab: false,
        registerSettingsTab: false, skipPushcutChannel: true, skipPwaChannel: true,
        skipTelegramChannel: true, skipDiscordChannel: true, skipTerminalChannel: true,
        skipIntentPrediction: true, cleanGhostTailscaleServeFn: async () => {}, toolCwd: root });
      if (!nexus?.httpServer) return simWorldFailure('daemon starts', 'runNexus returned no HTTP server');
      const response = await fetch(`${nexus.httpServer.url}/v1/desktop/overview/pane`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ launcher: 'shell' }),
      });
      const body = await response.json() as { terminalId?: string; error?: string };
      if (!response.ok || !body.terminalId) return simWorldFailure('daemon opens pane', JSON.stringify({ status: response.status, body }));
      terminalId = body.terminalId;
      store = new WorkerRegistryStore(join(root, 'nexus', 'worker-registry.sqlite'));
      const errors: string[] = [];
      const emitter = createAgentEventEmitter({ ws: 'desktop', socketPath: desktopPaneEventSocketPath(effectiveInstanceRoot()), pane: terminalId, log: (event, data) => errors.push(`${event}: ${JSON.stringify(data)}`) });
      emitter.seatState({ state: 'WAITING_APPROVAL', reason: 'APPROVAL_PENDING' });
      await emitter.flush();
      for (let i = 0; i < 60 && !store.eventsSince(0).some(e => e.workerId === `pane:desktop/${terminalId}` && e.type === 'state'); i++) await Bun.sleep(50);

      hub = spawnElanous(['--config-dir', realRoot, 'work', 'browser', 'companion', 'serve', '--port', '0'], { stateDir: realRoot, env: { ...process.env, ELANOUS_CAPSULE_PROD_DISPATCH: '0', HOME: realRoot, ELANOUS_NEXUS_DIR: join(realRoot, 'nexus') }, stdio: 'ignore' });
      let discovery = readHubDiscovery(realRoot);
      for (let i = 0; i < 200 && !discovery && hub.exitCode === null; i++) { await Bun.sleep(50); discovery = readHubDiscovery(realRoot); }
      if (!discovery) return simWorldFailure('browser companion discovery is readable', `CLI exit ${hub.exitCode}`);
      const stateResponse = await fetch(`http://127.0.0.1:${discovery.port}/v1/companion/state`, { method: 'POST', headers: { authorization: `Bearer ${discovery.token}` } });
      const state = await stateResponse.json() as { pairing?: { code?: string } };
      if (!stateResponse.ok || !state.pairing?.code) return simWorldFailure('browser pairing code is available');
      const pairingCode = state.pairing.code;
      const BunWebSocket = WebSocket as unknown as new (url: string, options: { headers: Record<string, string> }) => WebSocket;
      extension = new BunWebSocket(`ws://127.0.0.1:${discovery.port}/ext`, { headers: { Origin: 'chrome-extension://simkit' } });
      const peer = extension;
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('browser pairing timed out')), 5000);
        peer.onopen = () => peer.send(JSON.stringify({ type: 'hello', code: pairingCode, browser: 'Chrome', browserVersion: '140.0.0' }));
        peer.onerror = () => { clearTimeout(timeout); reject(new Error('browser extension connection failed')); };
        peer.onmessage = (event) => {
          const message = JSON.parse(String(event.data));
          if (message.type === 'welcome') { clearTimeout(timeout); resolve(); }
          if (message.type === 'request' && message.op === 'tabs') peer.send(JSON.stringify({ type: 'result', id: message.id, ok: true, result: { tabs: [{ id: 1, url: 'https://example.invalid', title: 'Sim', active: true }], unsharedTabs: 0 } }));
        };
      });
      const browserResponse = await fetch(`http://127.0.0.1:${discovery.port}/v1/companion/tabs`, { method: 'POST', headers: { authorization: `Bearer ${discovery.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ runId: 'run-evidence', actorId: 'browser-evidence' }) });
      if (!browserResponse.ok) return simWorldFailure(`browser action failed: ${browserResponse.status}`);
      const events = store.eventsSince(0);
      if (!events.some(e => e.workerId === `pane:desktop/${terminalId}` && e.type === 'state' && e.toState === 'needs-approval')) return simWorldFailure('daemon pane frame appears in worker_watch', `missing pane watch event: ${errors.join('; ')}`);
      if (!events.some(e => e.workerId === 'browser-evidence' && e.type === 'tool' && e.eventId !== undefined && e.detail?.includes('"action":"tabs"'))) return simWorldFailure('browser receipt appears in worker_watch', 'missing browser watch event');
      const world = readResourceLedger(resourceLedgerPath(root));
      if (!world.some(e => e.event === 'world-actor' && e.actor.id === `pane:desktop/${terminalId}` && e.actor.meta?.lastEvent === 'state')) return simWorldFailure('daemon pane frame appears in world ledger', 'missing pane world event');
      if (!world.some(e => e.event === 'world-actor' && e.actor.id === 'browser-evidence' && e.actor.meta?.lastEvent === 'tool')) return simWorldFailure('browser receipt appears in world ledger', 'missing browser world event');
      ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0, calls: 2, costUsd: 0, timeMs: 1 });
      return { ok: true };
    } finally {
      extension?.close();
      if (hub && hub.exitCode === null && hub.signalCode === null) { const exited = once(hub, 'exit'); hub.kill(); await exited; }
      if (terminalId) for (const terminal of findPreviewTerminalsById(terminalId)) terminal.pt.stop();
      __stopDesktopPaneEventHostForTest();
      store?.close();
      await nexus?.release();
      setTestStateRoot(oldRoot ?? null);
      if (oldConfig) setElanousConfigDir(oldConfig, oldSource); else resetElanousConfigDir();
      if (oldState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldState;
      closeSync(rootFd);
    }
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CORE-FINDINGS-BROWSER-WORLD-2',
  title: 'Desktop pane and both browser paths reach the actor ledgers',
  async run(ctx) {
    const result = await inProcessScene.run(ctx);
    if (!result.ok) return result;
    return serviceScene.run(ctx);
  },
}];
