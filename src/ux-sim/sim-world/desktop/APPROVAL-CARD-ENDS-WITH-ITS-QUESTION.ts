// APPROVAL-CARD-ENDS-WITH-ITS-QUESTION: the real chat server, chat connection and card. Only the socket and the tool are made up.
import { strict as assert } from 'node:assert';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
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
  id: 'APPROVAL-CARD-ENDS-WITH-ITS-QUESTION',
  title: 'An approval card closes when its question is over, and does not come back once the person went on without it',
  async run(ctx) {
    setDebugEnabled(false);
    const root = ctx.universeRoot;
    const output = join(root, 'tool-runs');
    const abort = new AbortController();
    let accept!: (handler: AcpConnectionHandler) => void;
    const accepted = new Promise<AcpConnectionHandler>(resolve => { accept = resolve; });
    const results: unknown[] = [];
    let call = 0;
    const runs = () => existsSync(output) ? readFileSync(output, 'utf8').split('\n').length - 1 : 0;
    const server = runAcpServer({
      shutdownSignal: abort.signal,
      hasSession: () => true,
      transportFactory: async handler => { accept(handler); return { kind: 'websocket', address: 'loopback', close: async () => {} }; },
      runTurn: async turn => {

        const dispatch = acpApprovalGatedDispatch(turn,
          async () => { appendFileSync(output, 'run\n'); return 'done'; }, new AbortController().signal);
        results.push(await dispatch('Bash', { command: 'fake outside device' }, { callId: `approval-${++call}` } as never));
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
    const daemon = () => new DaemonClient({ baseUrl: `http://127.0.0.1:${socket.port}`, token: '', provider: '' } as never);
    const client = daemon(), otherWindow = daemon();
    const reactGlobal = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const previous = reactGlobal.IS_REACT_ACT_ENVIRONMENT;
    reactGlobal.IS_REACT_ACT_ENVIRONMENT = true;
    const trees: { unmount(): void }[] = [];
    const connections: AcpConnection[] = [];
    function mount(first: AcpConnection, sessionId: string) {
      let card!: ReturnType<typeof useToolApproval>;
      let tree!: { unmount(): void; update(next: unknown): void };
      function Page({ acp }: { acp: AcpConnection }) { card = useToolApproval({ acp, sessionId }); return null; }
      return {
        async open() { await act(async () => { tree = create(createElement(Page, { acp: first })); trees.push(tree); }); },
        async use(acp: AcpConnection) { await act(async () => { tree.update(createElement(Page, { acp })); }); },
        get card() { return card; },
      };
    }
    try {
      const ask = (acp: AcpConnection) => acp.send('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'run the tool' }], _meta: { elanous: { chatWidgets: true } } }).catch(() => undefined);
      const first = client.connectAcp(); connections.push(first);
      const sessionId = (await first.ready)!;
      assert.ok(sessionId);
      const page = mount(first, sessionId); await page.open();
      // 1. Two windows show the same question. One answers: the other card closes, and the tool ran once.
      const beside = otherWindow.connectAcp({ sessionId }); connections.push(beside);
      const window2 = mount(beside, sessionId); await window2.open();
      await beside.ready;
      const turn = ask(first);
      await until(() => !!page.card.pendingRequest && !!window2.card.pendingRequest, 'both windows did not get the question');
      const old = window2.card.pendingRequest!;
      await act(async () => { page.card.choose(page.card.pendingRequest!, 'allow_once'); });
      await turn;
      await until(() => !window2.card.pendingRequest, 'the answered question stayed open in the other window');
      await act(async () => { window2.card.choose(old, 'allow_once'); });
      assert.equal(runs(), 1);
      // 2. The connection is cut, the person goes on without the question: at the reconnect it does not come back and its tool does not run.
      const second = ask(first);
      await until(() => !!page.card.pendingRequest, 'the second question did not open');
      beside.close();
      for (const open of sockets.splice(0)) open.close();
      await until(() => !!page.card.interruptedRequest, `the cut question was not kept as interrupted: ${first.state} ${JSON.stringify(page.card.pendingRequest)} ${results.length}`);
      assert.equal(page.card.goOnWithout(), true);
      const back = client.connectAcp({ sessionId }); connections.push(back);
      await page.use(back); await back.ready;
      await until(() => results.length === 2, 'the work behind the passed question still waits');
      assert.equal(page.card.pendingRequest, null);
      assert.equal(runs(), 1);
      await second;
      // 3. Only cut, not passed: the question without a deadline comes back even when the page is late with its card, and can be answered.
      const third = ask(back);
      await until(() => !!page.card.pendingRequest, 'the third question did not open');
      for (const open of sockets.splice(0)) open.close();
      await until(() => !!page.card.interruptedRequest, `the cut question was not kept the second time: ${back.state} ${results.length}`);
      const again = client.connectAcp({ sessionId }); connections.push(again);
      await again.ready; await wait(80);
      await page.use(again);
      await until(() => !!page.card.pendingRequest, 'the waiting question did not come back');
      assert.equal(page.card.interruptedRequest, null);
      await act(async () => { page.card.choose(page.card.pendingRequest!, 'allow_once'); });
      await until(() => results.length === 3, 'the answer after the reconnect did not reach the work');
      assert.equal(runs(), 2);
      await third;
      ctx.recorder.event('chat.question.ended', { closedInOtherWindow: true, passedStaysAway: true, waitingComesBack: true, toolRuns: 2 });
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
