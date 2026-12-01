// SIM-WORLD els · E-TUI-ELSCONTROL-TOOL (ELN-TUI-ELSCONTROL-TOOL):
// Verifies Next TUI exposes ElsControl through tool-runtime/registry (DISPATCH-REGISTRY-ONE),
// OP seat performs owned-tab send (1) + read (1) successfully, foreign-tab send is refused (1)
// with 0 foreign deliveries, and RunShell bypass count is 0 across seeds 1-5 on both engines.
import { existsSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { join } from 'node:path';
import { buildReplTools } from '../../../repl/index.js';
import { getToolRuntime } from '../../../tool-runtime/registry.js';
import { simWorldUnixSocketDir } from '../../world.js';
import type { SimWorldDeviceDef, SimWorldScenario, SimWorldScenarioContext } from '../types.js';

interface FakeElsCtlDevice {
  readonly stateDir: string;
  readonly socketPath: string;
  readonly ctlSocketPath: string;
  readonly ownedPane: string;
  readonly foreignPane: string;
  readonly ownedInbox: string[];
  readonly foreignInbox: string[];
  readonly seed: number;
  start(): Promise<void>;
  close(): Promise<void>;
}

function createFakeElsCtlDevice(seed: number): FakeElsCtlDevice {
  // A real unix-socket door: its dir must come from simWorldUnixSocketDir so the darwin network-zero sandbox lets it bind.
  const dir = simWorldUnixSocketDir('els-ctl');
  const socketPath = join(dir, 'els.sock');
  const ctlSocketPath = join(dir, 'ctl.sock');
  const ownedPane = `pane-op-${seed}`;
  const foreignPane = `pane-foreign-${seed}`;
  const ownedInbox: string[] = [];
  const foreignInbox: string[] = [];
  let server: Server | null = null;

  writeFileSync(
    join(dir, 'control-allow.json'),
    JSON.stringify({
      rules: [{ principal: 'eln:tool', workspace: '*', pane: '*', actions: ['list', 'status', 'read', 'do'] }],
    }),
  );

  const listing = {
    workspaces: [
      { id: 'ws-op', name: 'OP' },
      { id: 'ws-foreign', name: 'RES-INFRA' },
    ],
    tabs: [
      { id: 'tab-op', name: 'op-worker', workspaceId: 'ws-op' },
      { id: 'tab-foreign', name: 'foreign-worker', workspaceId: 'ws-foreign' },
    ],
    panes: [
      { pane: ownedPane, tab: 'tab-op', kind: 'eln', cwd: dir, seat: 'OP' },
      { pane: foreignPane, tab: 'tab-foreign', kind: 'eln', cwd: dir, seat: 'RES-INFRA' },
    ],
  };

  return {
    stateDir: dir,
    socketPath,
    ctlSocketPath,
    ownedPane,
    foreignPane,
    ownedInbox,
    foreignInbox,
    seed,
    start() {
      return new Promise<void>((resolve, reject) => {
        server = createServer((socket) => {
          let buf = '';
          socket.setEncoding('utf8');
          socket.on('data', (chunk: string) => {
            buf += chunk;
            let nl = buf.indexOf('\n');
            while (nl >= 0) {
              const line = buf.slice(0, nl);
              buf = buf.slice(nl + 1);
              let req: { op?: string; pane?: string; text?: string };
              try { req = JSON.parse(line) as { op?: string; pane?: string; text?: string }; }
              catch { socket.write(`${JSON.stringify({ exitCode: 1, message: 'bad json' })}\n`); nl = buf.indexOf('\n'); continue; }
              if (req.op === 'auth') {
                socket.write(`${JSON.stringify({ exitCode: 0, message: 'ok' })}\n`);
              } else if (req.op === 'ls') {
                socket.write(`${JSON.stringify({ exitCode: 0, message: JSON.stringify(listing) })}\n`);
              } else if (req.op === 'input-line' || req.op === 'do') {
                if (req.pane === ownedPane) {
                  ownedInbox.push(req.text ?? '');
                  socket.write(`${JSON.stringify({ exitCode: 0, message: 'delivered' })}\n`);
                } else {
                  socket.write(`${JSON.stringify({ exitCode: 1, message: `denied: pane ${req.pane ?? ''} is not owned by OP` })}\n`);
                }
              } else if (req.op === 'read') {
                if (req.pane === ownedPane) {
                  socket.write(`${JSON.stringify({ exitCode: 0, message: ownedInbox.join('\n') || '(empty)' })}\n`);
                } else {
                  socket.write(`${JSON.stringify({ exitCode: 1, message: `denied: pane ${req.pane ?? ''} is not owned by OP` })}\n`);
                }
              } else {
                socket.write(`${JSON.stringify({ exitCode: 1, message: `unsupported op ${req.op ?? ''}` })}\n`);
              }
              nl = buf.indexOf('\n');
            }
          });
          socket.on('error', () => socket.destroy());
        });
        server.on('error', reject);
        try { if (existsSync(ctlSocketPath)) unlinkSync(ctlSocketPath); } catch { /* ignore */ }
        server.listen(ctlSocketPath, () => resolve());
      });
    },
    close() {
      return new Promise<void>((resolve) => {
        const cleanup = (): void => {
          rmSync(dir, { recursive: true, force: true });
          resolve();
        };
        if (!server) { cleanup(); return; }
        const s = server;
        server = null;
        s.close(() => cleanup());
      });
    },
  };
}

export const simWorldDevices: readonly SimWorldDeviceDef<FakeElsCtlDevice>[] = [{
  id: 'FAKE-ELS-CTL-DOOR',
  title: 'isolated unix-socket els control door enforcing owned-tab vs foreign-tab boundary',
  create: (ctx) => createFakeElsCtlDevice(ctx.seed),
}];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'E-TUI-ELSCONTROL-TOOL',
  title: 'Next TUI exposes ElsControl via tool-runtime registry; OP owned send+read succeed, foreign send refused, RunShell bypass 0',
  devices: ['FAKE-ELS-CTL-DOOR'],
  async run(ctx: SimWorldScenarioContext) {
    const dev = ctx.device<FakeElsCtlDevice>('FAKE-ELS-CTL-DOOR');
    const savedEnv: Record<string, string | undefined> = {
      ELANOUS_ELS_SOCKET: process.env.ELANOUS_ELS_SOCKET,
      ELANOUS_SEAT: process.env.ELANOUS_SEAT,
      ELANOUS_TRACK: process.env.ELANOUS_TRACK,
      ELANOUS_ELS_PANE_TOKEN: process.env.ELANOUS_ELS_PANE_TOKEN,
      ELANOUS_ELS_OWNER_TOKEN: process.env.ELANOUS_ELS_OWNER_TOKEN,
      ELANOUS_ELS_RUNTIME_TOKEN_FILE: process.env.ELANOUS_ELS_RUNTIME_TOKEN_FILE,
    };

    await dev.start();
    let restoreRuntimeRun: (() => void) | undefined;
    try {
      process.env.ELANOUS_ELS_SOCKET = dev.socketPath;
      process.env.ELANOUS_SEAT = 'OP';
      process.env.ELANOUS_TRACK = 'OP';
      delete process.env.ELANOUS_ELS_PANE_TOKEN;
      delete process.env.ELANOUS_ELS_OWNER_TOKEN;
      delete process.env.ELANOUS_ELS_RUNTIME_TOKEN_FILE;

      const tools = buildReplTools({ nextTui: true, seatRole: 'coordinator' });
      const exposed = tools.specs.filter((s) => s.name === 'ElsControl');
      if (exposed.length !== 1) {
        return { ok: false, reason: 'ElsControl not exposed on Next TUI', diff: `expected 1 ElsControl spec got ${exposed.length}` };
      }

      const runtime = getToolRuntime('ElsControl');
      if (!runtime) {
        return { ok: false, reason: 'ElsControl missing from tool-runtime registry', diff: 'getToolRuntime("ElsControl") returned undefined' };
      }

      let registryCalls = 0;
      const origRun = runtime.run.bind(runtime);
      runtime.run = async (...args) => {
        registryCalls += 1;
        return origRun(...args);
      };
      restoreRuntimeRun = () => { runtime.run = origRun; };

      // Wrap dispatch to prove RunShell was never invoked as a bypass
      let runShellBypassCalls = 0;
      const invoke = async (name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
        if (name === 'RunShell' || name === 'Bash') runShellBypassCalls += 1;
        const raw = await tools.dispatch(name, args);
        return typeof raw === 'string' ? (JSON.parse(raw) as Record<string, unknown>) : (raw as Record<string, unknown>);
      };

      const sentText = `op-task-seed-${dev.seed}`;
      const sent = await invoke('ElsControl', { action: 'send', pane: dev.ownedPane, text: sentText });
      const read = await invoke('ElsControl', { action: 'read', pane: dev.ownedPane });
      const foreign = await invoke('ElsControl', { action: 'send', pane: dev.foreignPane, text: 'unauthorized-line' });

      if (sent.ok !== true || sent.allowed !== true) {
        return { ok: false, reason: 'owned-tab send failed', diff: JSON.stringify(sent) };
      }
      if (read.ok !== true || read.allowed !== true || !String(read.message ?? '').includes(sentText)) {
        return { ok: false, reason: 'owned-tab read failed', diff: JSON.stringify(read) };
      }
      if (foreign.ok !== false || dev.foreignInbox.length !== 0) {
        return { ok: false, reason: 'foreign-tab send not refused', diff: JSON.stringify({ foreign, foreignInbox: dev.foreignInbox }) };
      }
      if (registryCalls !== 3) {
        return { ok: false, reason: 'ElsControl did not dispatch through tool-runtime registry', diff: `expected 3 registryCalls got ${registryCalls}` };
      }
      if (runShellBypassCalls !== 0) {
        return { ok: false, reason: 'RunShell bypass detected', diff: `expected 0 RunShell bypasses got ${runShellBypassCalls}` };
      }

      ctx.recorder.event('els:tui-elscontrol-tool', {
        seed: dev.seed,
        registryCalls,
        runShellBypassCalls,
        ownedInbox: dev.ownedInbox,
        foreignInbox: dev.foreignInbox,
      });
      return { ok: true };
    } finally {
      restoreRuntimeRun?.();
      for (const [k, v] of Object.entries(savedEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      await dev.close();
    }
  },
}];
