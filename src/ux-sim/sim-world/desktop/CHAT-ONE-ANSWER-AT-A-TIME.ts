// CHAT-ONE-ANSWER-AT-A-TIME — two windows (or a phone) that write in one chat at the same moment get two whole answers. Real chat
// clients over real loopback WebSockets into the real ACP server; the model is synthetic: it writes the words of the question it
// was asked, one at a time, until its own turn is stopped.
import type { AcpConnectionHandler } from '../../../acp/transport/index.js';
import { runAcpServer } from '../../../acp/server.js';
import { DaemonClient } from '../../../../apps/pwa/src/lib/daemon-client.js';
import { runChatTurnAcp } from '../../../../apps/pwa/src/lib/chat-runtime.js';
import { setDebugEnabled } from '../../../../apps/pwa/src/lib/debug.js';
import type { SimWorldScenario } from '../types.js';

const WORDS = 20;
const wait = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });
const whole = (name: string) => Array.from({ length: WORDS }, (_, i) => `${name}${i} `).join('').trim();

async function withChat<T>(use: (open: (sessionId?: string) => Promise<{ connection: ReturnType<DaemonClient['connectAcp']>; sessionId: string }>, ran: string[], began: Map<string, number>) => Promise<T>): Promise<T> {
  const stop = new AbortController();
  const ran: string[] = [];
  const began = new Map<string, number>();
  let accept!: (handler: AcpConnectionHandler) => void;
  const accepting = new Promise<AcpConnectionHandler>((resolve) => { accept = resolve; });
  const server = runAcpServer({
    shutdownSignal: stop.signal,
    toolApproval: 'off',
    hasSession: () => true,
    runTurn: async (turn) => {
      ran.push(turn.userText);
      began.set(turn.userText, Date.now());
      if (turn.userText === 'fail') throw new Error('the model failed');
      // «deaf» is a turn whose tool ignores Stop.
      for (let i = 0; i < WORDS && (turn.userText === 'deaf' || !turn.isAborted()); i++) {
        await turn.push(`${turn.userText}${i} `);
        await wait(turn.userText === 'deaf' ? 400 : turn.userText === 'ten' ? 200 : 5);
      }
      if (turn.userText === 'deaf') {
        // Its tool ends while the next answer is being written.
        await turn.pushToolCall({ id: 'late', name: 'late-tool', args: {} });
        await turn.pushToolResult({ id: 'late', name: 'late-tool', result: 'late result' });
        ran.push('late tool ended');
      }
    },
    transportFactory: async (handler) => {
      accept(handler);
      return { kind: 'websocket', address: 'loopback', close: async () => {} };
    },
  });
  const handler = await accepting;
  type Peer = { feed: WritableStreamDefaultWriter<Uint8Array> };
  const socket = Bun.serve<Peer | undefined>({
    port: 0, hostname: '127.0.0.1',
    fetch: (req, srv) => srv.upgrade(req, { data: undefined }) ? undefined : new Response('no', { status: 400 }),
    websocket: {
      open(ws) {
        const inbound = new TransformStream<Uint8Array, Uint8Array>();
        ws.data = { feed: inbound.writable.getWriter() };
        void handler({
          readable: inbound.readable, writable: new WritableStream<Uint8Array>({ write: (chunk) => { ws.send(chunk); } }),
          peerId: crypto.randomUUID(), close: async () => ws.close(),
        });
      },
      message(ws, frame) { void ws.data!.feed.write(typeof frame === 'string' ? new TextEncoder().encode(frame) : new Uint8Array(frame)); },
      close(ws) { void ws.data?.feed.close().catch(() => undefined); },
    },
  });
  const client = new DaemonClient({ baseUrl: `http://127.0.0.1:${socket.port}`, token: '', provider: '' } as never);
  const open: { close(): void }[] = [];
  try {
    return await use(async (sessionId) => {
      const connection = client.connectAcp(sessionId ? { sessionId } : undefined);
      open.push(connection);
      const id = await connection.ready;
      if (!id) throw new Error('the chat did not connect');
      return { connection, sessionId: id };
    }, ran, began);
  } finally {
    for (const connection of open) connection.close();
    await socket.stop(true);
    stop.abort();
    await server;
  }
}

type Turn = { text: string; end: string | undefined; tools: number };
const settle = (run: ReturnType<typeof runChatTurnAcp>): Promise<Turn> =>
  run.then((r) => ({ text: r.message.text.trim(), end: r.message.meta?.stopReason, tools: r.message.blocks?.filter((block) => block.kind === 'tool_use').length ?? 0 }), (error: Error) => ({ text: '', end: `error: ${error.message}`, tools: 0 }));

async function play() {
  return withChat(async (open, ran, began) => {
    const a = await open();
    const b = await open(a.sessionId);
    const say = (at: typeof a, text: string, signal?: AbortSignal) =>
      settle(runChatTurnAcp(at.connection, text, { sessionId: at.sessionId } as never, signal ? { signal } : {}));

    // 1 — both windows send at once.
    const together = await Promise.all([say(a, 'one'), say(b, 'two')]);
    // 2 — Stop in the first window ends its answer; the message of the second window then runs.
    const stopA = new AbortController();
    const stopped = say(a, 'three', stopA.signal);
    await wait(20);
    const after = say(b, 'four');
    await wait(20);
    stopA.abort();
    const stopFirst = [await stopped, await after];
    // 3 — Stop in the waiting window takes back its own message and leaves the answer the other window reads.
    const stopB = new AbortController();
    const reading = say(a, 'five');
    await wait(20);
    const takenBack = say(b, 'six', stopB.signal);
    await wait(20);
    stopB.abort();
    const stopWaiting = [await reading, await takenBack];
    // 4 — a failed answer does not hold the next one.
    const failed = say(a, 'fail');
    const next = await say(b, 'seven');
    await failed;
    // 5 — other chats are never held: six at once.
    const others = await Promise.all(Array.from({ length: 5 }, () => open()));
    const [, ...free] = await Promise.all([say(a, 'eight'), ...others.map(async (other, i) => { const from = Date.now(); const turn = await say(other, `nine${i}-`); return { ...turn, ms: Date.now() - from }; })]);
    // 6 — a tool that ignores Stop holds the chat for the grace only (5 s), not for its own 8 s. It ends while the next answer
    // is being written, and leaves no word and no tool card in that answer.
    const stopDeaf = new AbortController();
    void say(a, 'deaf', stopDeaf.signal);
    await wait(50);
    stopDeaf.abort();
    const from = Date.now();
    const afterDeaf = await say(b, 'ten');
    const heldMs = began.get('ten')! - from;
    return { together, stopFirst, stopWaiting, next, free, afterDeaf, heldTooLong: heldMs > 6_500, ran };
  });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-ONE-ANSWER-AT-A-TIME',
  title: 'Two windows that write in one chat at once get two whole answers in order',
  async run(ctx) {
    setDebugEnabled(false); // the scene runner reads its result from stdout
    const seen = await play();
    const said = (turn: Turn | undefined, name: string) => turn?.text === whole(name) && turn.end === 'end_turn';
    const checks = {
      together: said(seen.together[0], 'one') && said(seen.together[1], 'two'),
      stopFirst: seen.stopFirst[0]?.end === 'cancelled' && said(seen.stopFirst[1], 'four'),
      stopWaiting: said(seen.stopWaiting[0], 'five') && seen.stopWaiting[1]?.end === 'cancelled' && !seen.ran.includes('six'),
      afterFailure: said(seen.next, 'seven'),
      otherChat: seen.free.length === 5 && seen.free.every((turn, i) => said(turn, `nine${i}-`) && turn.ms < 2_000),
      deafTool: !seen.heldTooLong && said(seen.afterDeaf, 'ten') && seen.afterDeaf.tools === 0 && seen.ran.at(-1) === 'late tool ended',
      onceEach: new Set(seen.ran).size === seen.ran.length,
    };
    ctx.recorder.event('chat.turn-order', checks);
    return Object.values(checks).every(Boolean) ? { ok: true } : { ok: false, diff: JSON.stringify({ checks, seen }).slice(0, 2_000) };
  },
}];
