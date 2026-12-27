import { strict as assert } from 'node:assert';
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { runAcpServer } from '../../../acp/server.js';
import { acpApprovalGatedDispatch } from '../../../acp/core-turn-bridge.js';
import type { AcpConnectionHandler } from '../../../acp/transport/index.js';
import { DaemonClient } from '../../../../apps/pwa/src/lib/daemon-client.js';
import { useToolApproval } from '../../../../apps/pwa/src/components/tool-approval/use-tool-approval.js';
import type { AcpConnection } from '../../../../apps/pwa/src/lib/daemon-client.js';
import { setDebugEnabled } from '../../../../apps/pwa/src/lib/debug.js';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement } = requirePwa('react');
const { act, create } = requirePwa('react-test-renderer');
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
async function until(condition: () => boolean, message: string) {
  const end = Date.now() + 3000;
  while (!condition()) { if (Date.now() > end) throw new Error(message); await act(async () => { await wait(10); }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-QUESTION-SURVIVES-RECONNECT',
  title: 'An unanswered approval returns after the chat reconnects',
  async run(ctx) {
    setDebugEnabled(false);
    const root = ctx.universeRoot;
    const output = join(root, 'tool-runs');
    const abort = new AbortController();
    let accept!: (handler: AcpConnectionHandler) => void;
    const accepted = new Promise<AcpConnectionHandler>(resolve => { accept = resolve; });
    let result: unknown;
    const server = runAcpServer({
      shutdownSignal: abort.signal,
      hasSession: () => true,
      transportFactory: async handler => { accept(handler); return { kind: 'websocket', address: 'loopback', close: async () => {} }; },
      runTurn: async turn => {
        const approve = turn.approveTool!;
        const dispatch = acpApprovalGatedDispatch({ ...turn, approveTool: req => approve({ ...req, timeoutMs: 1800 }) },
          async () => { appendFileSync(output, 'run\n'); return 'done'; }, new AbortController().signal);
        result = await dispatch('Bash', { command: 'fake outside device' }, { callId: 'approval-1' } as never);
      },
    });
    const handler = await accepted;
    type Peer = { feed: WritableStreamDefaultWriter<Uint8Array> };
    const sockets: { close(): void }[] = [];
    const socket = Bun.serve<Peer | undefined>({
      port: 0, hostname: '127.0.0.1',
      fetch: (req, srv) => srv.upgrade(req, { data: undefined }) ? undefined : new Response('no', { status: 400 }),
      websocket: {
        open(ws) {
          sockets.push(ws);
          const inbound = new TransformStream<Uint8Array, Uint8Array>();
          ws.data = { feed: inbound.writable.getWriter() };
          void handler({ readable: inbound.readable, writable: new WritableStream<Uint8Array>({ write: chunk => { ws.send(chunk); } }),
            peerId: 'page', close: async () => ws.close() });
        },
        message(ws, frame) { void ws.data!.feed.write(typeof frame === 'string' ? new TextEncoder().encode(frame) : new Uint8Array(frame)); },
        close(ws) { void ws.data?.feed.close().catch(() => undefined); },
      },
    });
    const client = new DaemonClient({ baseUrl: `http://127.0.0.1:${socket.port}`, token: '', provider: '' } as never);
    const reactGlobal = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const previous = reactGlobal.IS_REACT_ACT_ENVIRONMENT;
    reactGlobal.IS_REACT_ACT_ENVIRONMENT = true;
    const trees: { unmount(): void }[] = [];
    const connections: AcpConnection[] = [];
    function mount(connection: AcpConnection, sessionId: string) {
      let card!: ReturnType<typeof useToolApproval>;
      function Page() { card = useToolApproval({ acp: connection, sessionId }); return null; }
      return { async open() { await act(async () => { trees.push(create(createElement(Page))); }); }, get card() { return card; } };
    }
    try {
      const first = client.connectAcp(); connections.push(first);
      const sessionId = await first.ready;
      assert.ok(sessionId);
      const page1 = mount(first, sessionId); await page1.open();
      const turn = first.send('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'run the tool' }] }).catch(() => undefined);
      await until(() => !!page1.card.pendingRequest, 'first approval did not appear');
      const firstTimeout = page1.card.pendingRequest!.timeoutMs!;
      assert.ok(firstTimeout > 1500 && firstTimeout <= 1800);
      await wait(350);
      sockets[0]!.close();
      await until(() => first.state === 'CLOSED' || first.state === 'FAILED', 'first socket did not close');
      const second = client.connectAcp({ sessionId }); connections.push(second);
      const page2 = mount(second, sessionId); await page2.open();
      assert.equal(await second.ready, sessionId);
      await until(() => !!page2.card.pendingRequest, 'approval did not return after connection cut');
      const remaining = page2.card.pendingRequest!.timeoutMs!;
      assert.ok(remaining > 0 && remaining < firstTimeout - 200, `remaining ${remaining}, first ${firstTimeout}`);
      assert.equal(page2.card.pendingRequest!.toolCall.toolCallId, 'approval-1');
      await act(async () => { page2.card.choose(page2.card.pendingRequest!, 'allow_once'); });
      await until(() => result !== undefined, 'approved tool did not complete');
      assert.equal(result, 'done');
      assert.equal(readFileSync(output, 'utf8'), 'run\n');
      await turn;
      ctx.recorder.event('chat.question.reconnected', { sameCard: true, remainingDecreased: true, toolRuns: 1 });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: error instanceof Error ? error.message : String(error) };
    } finally {
      for (const tree of trees) await act(async () => { tree.unmount(); });
      reactGlobal.IS_REACT_ACT_ENVIRONMENT = previous;
      for (const connection of connections) connection.close();
      await socket.stop(true); abort.abort(); await server;
    }
  },
}];
