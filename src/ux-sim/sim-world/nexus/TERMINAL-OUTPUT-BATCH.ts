// Synthetic PTY events through the shipped web-terminal and ACP entry points.
import { strict as assert } from 'node:assert';
import * as acp from '@agentclientprotocol/sdk';
import { parseElanousTermEnvelope } from '../../../acp/elanous-extensions.js';
import { runAcpServer } from '../../../acp/server.js';
import type { AcpConnectionHandler } from '../../../acp/transport/index.js';
import { createInProcessAcpBridge } from '../../../tui-client/acp-transport-local.js';
import type { PreviewTerminal } from '../../../preview/terminal.js';
import { OutputBacklog } from '../../../web-terminal/output-backlog.js';
import { registerPreviewTerminalForWebTap, endPreviewTerminalForWebTap, __resetPreviewTapRegistry } from '../../../web-terminal/preview-tap-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
function fakeTerminal(onWrite?: (data: string) => void) {
  const taps = new Set<(chunk: string) => void>();
  const events: string[] = [];
  const emit = (chunk: string) => { for (const tap of [...taps]) tap(chunk); };
  const pt = { isAlive: true, pid: 1, cols: 80, rows: 24, start() {}, stop() {},
    render: () => '', renderNow: async () => '', paintNow: async () => '',
    write(data: string) { onWrite?.(data); emit(data); },
    resize(cols: number, rows: number) { events.push(`resize:${cols}:${rows}`); },
    addRawOutputTap(cb: (chunk: string) => void) { taps.add(cb); return () => taps.delete(cb); },
  } as unknown as PreviewTerminal;
  return { pt, emit, events };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TERMINAL-OUTPUT-BATCH',
  title: 'Terminal output batching preserves latency, bounds, and order',
  async run(ctx) {
    let echoTicks = 0;
    const terminals = Array.from({ length: 8 }, (_, index) => index === 1 ? fakeTerminal(() => { echoTicks += 1; }) : fakeTerminal());
    const messages: string[][] = Array.from({ length: 8 }, () => []);
    const timeline: string[] = [];
    const handle = {
      async terminalOutput(_session: string, terminal: string, data: string) { messages[Number(terminal)].push(data); timeline.push(`output:${data}`); return true; },
      async terminalExit(_session: string, terminal: string) { timeline.push(`exit:${terminal}`); return true; },
    };
    let accept!: AcpConnectionHandler;
    const stop = new AbortController();
    let done!: Promise<unknown>;
    let client: ReturnType<ReturnType<typeof acp.client>['connect']> | undefined;
    let bridge: ReturnType<typeof createInProcessAcpBridge> | undefined;
    try {
      // Eight separate taps: an output event for one shell must not hold another.
      for (let i = 0; i < 8; i++) registerPreviewTerminalForWebTap(terminals[i].pt, 'viewer', String(i), handle);
      terminals[0].emit('A');
      assert.deepEqual(messages[0], ['A'], 'first piece after a pause is synchronous');
      let generated = 'A'; let maxWaiting = 0;
      const chunk = 'x'.repeat(1024);
      for (let i = 0; i < 5120; i++) {
        terminals[0].emit(chunk); generated += chunk;
        const emitted = messages[0].reduce((sum, data) => sum + data.length, 0);
        maxWaiting = Math.max(maxWaiting, generated.length - emitted);
        if (i === 2560) { terminals[1].pt.write('key'); assert.deepEqual(messages[1], ['key']); }
      }
      registerPreviewTerminalForWebTap(terminals[0].pt, 'viewer', '0', handle);
      assert.equal(messages[0].join(''), generated, 'reattach drains in order');
      assert.ok(messages[0].length <= 1500, '5 MiB must use at most 1500 messages');
      assert.ok(maxWaiting <= 524288, 'batch pending must remain under 512 KiB for 1 KiB ASCII pieces');
      terminals[0].emit('B'); terminals[0].emit('C');
      endPreviewTerminalForWebTap(terminals[0].pt, 0);
      assert.equal(messages[0].join(''), generated + 'BC', 'exit drains in order');
      assert.deepEqual(timeline.slice(-2), ['output:C', 'exit:0']);

      // A stalled viewer holds its first send; inspect the real backlog's bounded waiting store.
      let release!: () => void;
      const delivered: string[] = [];
      const backlog = new OutputBacklog((data) => { delivered.push(data); return new Promise<void>((r) => { release = r; }); }, async () => async () => 'SCREEN');
      void backlog.push('first');
      for (let i = 0; i < 60; i++) {
        void backlog.push('z'.repeat(100_000));
        const waiting = (backlog as unknown as { waiting: { size: number } }).waiting.size;
        assert.ok(waiting <= 4_194_304, 'slow page pending exceeds fixed 4 MiB bound');
      }
      release(); await wait(0);
      assert.equal(delivered.length, 2); assert.ok(delivered[1].endsWith('SCREEN'));
      release(); await backlog.settled();

      // The product's ACP request handler routes keys to an echoing fake shell and output back to the client.
      const echo = terminals[1]; let received = ''; let keyStart: number | undefined; const samples: number[] = [];
      await new Promise<void>((resolve) => {
        done = runAcpServer({ shutdownSignal: stop.signal, extMethodAllowlist: ['terminal/'], createWebTerminal: () => echo.pt,
          transportFactory: async (onPeer) => { accept = onPeer; resolve(); return { kind: 'in-process', address: 'batch-scene://', close: async () => {} }; } });
      });
      bridge = createInProcessAcpBridge();
      const b = bridge;
      const gone = Promise.resolve(accept({ ...b.a, peerId: 'batch-scene', close: () => b.a.writable.close() }));
      client = acp.client({ name: 'batch-scene' }).onNotification(acp.methods.client.session.update, ({ params }) => {
        const update = params.update as { sessionUpdate: string; content?: { text?: string } };
        const env = update.sessionUpdate === 'agent_thought_chunk' ? parseElanousTermEnvelope(update.content?.text ?? '') : null;
        if (env?.method === 'terminalOutput') {
          received += env.payload.data;
          if (keyStart !== undefined) { samples.push(echoTicks - keyStart); keyStart = undefined; }
        }
      }).connect(acp.ndJsonStream(b.b.writable, b.b.readable));
      await client.agent.request(acp.methods.agent.initialize, { protocolVersion: 1, clientCapabilities: { _meta: { elanous: { term: { terminalOutput: true, terminalExit: true } } } } });
      const { sessionId } = await client.agent.request(acp.methods.agent.session.new, { cwd: ctx.universeRoot, mcpServers: [] });
      await client.agent.request('terminal/spawn', { sessionId, terminalId: 'echo', cwd: ctx.universeRoot });
      for (let i = 0; i < 20; i++) {
        // Five MiB is printed in another terminal while the page sends keys.
        terminals[2].emit(chunk.repeat(256));
        await wait(15); keyStart = echoTicks;
        const before = received.length;
        await client.agent.request('terminal/input', { sessionId, terminalId: 'echo', data: 'k' });
        for (let n = 0; n < 100 && received.length === before; n++) await wait(1);
        assert.equal(received.length, before + 1, 'key echo must arrive');
      }
      samples.sort((a, b) => a - b);
      assert.equal(samples.length, 20);
      const p95 = samples[18];
      assert.ok(p95 < 5, `key round trip p95 ${p95} ms must be below 5 ms`);
      ctx.recorder.event('terminal-output-batch.measurements', { messages: messages[0].length, maxWaiting, terminals: 8, keyP95Ms: p95 });

      // Observe the real ACP resize call while the tap has a queued second piece.
      const order: string[] = [];
      const resizeTerminal = fakeTerminal();
      const observed = { terminalOutput: async (_s: string, _t: string, data: string) => { order.push(`output:${data}`); return true; } };
      registerPreviewTerminalForWebTap(resizeTerminal.pt, sessionId, 'resize-test', observed);
      registerPreviewTerminalForWebTap(resizeTerminal.pt, 'other-viewer', 'resize-test', observed);
      resizeTerminal.pt.resize = ((cols: number, rows: number) => { order.push(`resize:${cols}:${rows}`); }) as PreviewTerminal['resize'];
      resizeTerminal.emit('first'); resizeTerminal.emit('queued');
      await client.agent.request('terminal/resize', { sessionId, terminalId: 'resize-test', cols: 100, rows: 30 });
      if (JSON.stringify(order) !== JSON.stringify(['output:first', 'output:first', 'output:queued', 'output:queued', 'resize:100:30'])) {
        return simWorldFailure(`resize must flush waiting output before resizing; observed ${JSON.stringify(order)}`, 'resize must flush waiting output before resizing');
      }
      client.close(); await b.b.writable.close(); await gone; client = undefined;
      return { ok: true };
    } finally {
      client?.close();
      if (bridge) { try { await bridge.b.writable.close(); } catch { /* already closed */ } }
      __resetPreviewTapRegistry();
      stop.abort(); if (done) await done;
    }
  },
}];
