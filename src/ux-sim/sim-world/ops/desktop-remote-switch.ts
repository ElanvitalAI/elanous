import * as acp from '@agentclientprotocol/sdk';
import { runAcpServer } from '../../../acp/server.js';
import type { AcpConnectionHandler } from '../../../acp/transport/index.js';
import { PreviewTerminal, type PreviewRegistryDeps } from '../../../preview/terminal.js';
import type { PtyEvent, PtyHandle } from '../../../pty-shell/registry.js';
import { createInProcessAcpBridge } from '../../../tui-client/acp-transport-local.js';
import { unregisterPreviewTerminalForWebTap } from '../../../web-terminal/preview-tap-registry.js';
import type { SimWorldScenario } from '../types.js';

function replyFields(reply: unknown): Record<string, unknown> {
  if (!reply || typeof reply !== 'object' || Array.isArray(reply)) {
    throw new Error('Expected an ACP result object');
  }
  return reply as Record<string, unknown>;
}

export async function exerciseDesktopReconnect(universeRoot: string, terminalId: string) {
  const terminals: PreviewTerminal[] = [];
  const listeners = new Set<(event: PtyEvent) => void>();
  const writes: Array<{ ptyId: string; data: string }> = [];
  let starts = 0;
  let kills = 0;
  let screenUpdated!: () => void;
  const updated = new Promise<void>((resolve) => { screenUpdated = resolve; });
  const registry: PreviewRegistryDeps = {
    startPty: () => {
      const id = `fake-pty-${++starts}`;
      const device = {
        id,
        canWrite: () => true,
        write: (data: string) => { writes.push({ ptyId: id, data }); return true; },
        resize: () => {},
        kill: () => { kills++; },
      } satisfies Pick<PtyHandle, 'id' | 'canWrite' | 'write' | 'resize' | 'kill'>;
      // PreviewTerminal uses these five operations at the external PTY boundary.
      return device as unknown as PtyHandle;
    },
    onPtyEvent: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    unregisterPty: () => true,
  };

  const stop = new AbortController();
  let acceptPeer!: (handler: AcpConnectionHandler) => void;
  const accepting = new Promise<AcpConnectionHandler>((resolve) => { acceptPeer = resolve; });
  const server = runAcpServer({
    shutdownSignal: stop.signal,
    extMethodAllowlist: ['terminal/spawn', 'terminal/input'],
    createWebTerminal: (options) => {
      const terminal = new PreviewTerminal({ ...options, onUpdate: screenUpdated }, undefined, registry);
      terminals.push(terminal);
      return terminal;
    },
    transportFactory: async (accept) => {
      acceptPeer(accept);
      return { kind: 'in-process', address: 'desktop-reconnect://', close: async () => {} };
    },
  });
  const disconnects = new Set<() => Promise<void>>();
  let peers = 0;
  async function connect(accept: AcpConnectionHandler) {
    const bridge = createInProcessAcpBridge();
    const closed = Promise.resolve(accept({
      ...bridge.a, peerId: `desktop-peer-${++peers}`,
      close: () => bridge.a.writable.close(),
    }));
    const client = acp.client({ name: 'synthetic-desktop' }).connect(acp.ndJsonStream(bridge.b.writable, bridge.b.readable));
    const disconnect = async () => {
      disconnects.delete(disconnect);
      client.close();
      await bridge.b.writable.close();
      await closed;
    };
    disconnects.add(disconnect);
    await client.agent.request(acp.methods.agent.initialize, { protocolVersion: 1, clientCapabilities: {} });
    const { sessionId } = await client.agent.request(acp.methods.agent.session.new, { cwd: universeRoot, mcpServers: [] });
    return {
      disconnect,
      attach: async () => replyFields(await client.agent.request('terminal/spawn', {
        sessionId, terminalId, cwd: universeRoot, replay: true,
      })),
      input: async (data: string) => replyFields(await client.agent.request('terminal/input', { sessionId, terminalId, data })),
    };
  }

  try {
    const accept = await Promise.race([accepting, server.then(() => { throw new Error('ACP transport stopped early'); })]);
    const first = await connect(accept);
    const second = await connect(accept);
    const initial = await Promise.all([first.attach(), second.attach()]);
    await Promise.all([first.disconnect(), second.disconnect()]);
    for (const listener of listeners) {
      listener({ type: 'output', id: 'fake-pty-1', chunk: 'Output while disconnected' });
    }
    await updated;
    const returning = await connect(accept);
    const restored = await returning.attach();
    const input = await returning.input('echo resumed\r');
    return {
      statuses: initial.map((row) => row.status).sort(),
      restoredStatus: restored.status,
      snapshotLine: typeof restored.snapshot === 'string' ? restored.snapshot.split('\n')[0]?.trimEnd() : null,
      starts, kills, writes, delivered: input.delivered,
    };
  } finally {
    try {
      await Promise.all([...disconnects].map((disconnect) => disconnect()));
    } finally {
      stop.abort();
      await server;
      for (const terminal of terminals) {
        unregisterPreviewTerminalForWebTap(terminal);
        terminal.stop();
      }
    }
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-REMOTE-SWITCH',
  title: 'One 16 GB desktop profile reconnects to one resident terminal',
  async run(ctx) {
    // Synthetic hardware profile. The measurable resource here is PTY count.
    const profile = { machineCount: 1, ramGb: 16 };
    const observed = await exerciseDesktopReconnect(ctx.universeRoot, `split-desktop-reconnect-${ctx.seed}`);
    ctx.recorder.event('desktop.terminal.reconnect', { profile, ...observed });
    if (observed.statuses.join(',') !== 'attached,spawned' || observed.starts !== 1 || observed.kills !== 0
      || observed.restoredStatus !== 'attached' || observed.snapshotLine !== 'Output while disconnected'
      || observed.delivered !== true || observed.writes.length !== 1
      || observed.writes[0]?.ptyId !== 'fake-pty-1' || observed.writes[0]?.data !== 'echo resumed\r') {
      return { ok: false, diff: JSON.stringify(observed) };
    }
    return { ok: true };
  },
}];
