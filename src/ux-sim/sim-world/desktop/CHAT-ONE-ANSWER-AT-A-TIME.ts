// CHAT-ONE-ANSWER-AT-A-TIME — two windows (or a phone) that write in one chat at the same moment get two whole answers. Real chat
// clients over real loopback WebSockets into the real ACP server; the model is synthetic: it writes the words of the question it
// was asked, one at a time, until its own turn is stopped.
import type { AcpConnectionHandler } from '../../../acp/transport/index.js';
import { runAcpServer, type AcpServerOptions } from '../../../acp/server.js';
import { DaemonClient } from '../../../../apps/pwa/src/lib/daemon-client.js';
import { runChatTurnAcp } from '../../../../apps/pwa/src/lib/chat-runtime.js';
import { setDebugEnabled } from '../../../../apps/pwa/src/lib/debug.js';
import type { SimWorldScenario } from '../types.js';

const WORDS = 20;
const wait = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });
const whole = (name: string) => Array.from({ length: WORDS }, (_, i) => `${name}${i} `).join('').trim();

/** `more`: another scene's own model, or a handle of the server. */
export async function withChat<T>(use: (open: (sessionId?: string) => Promise<{ connection: ReturnType<DaemonClient['connectAcp']>; sessionId: string; disconnect: () => Promise<void> }>, ran: string[], began: Map<string, number>, messageIds: unknown[], barrier: { arrived: string[]; timedOut: boolean }) => Promise<T>, more: Pick<AcpServerOptions, 'runTurn' | 'onAnswerEndsHandle'> = {}): Promise<T> {
  const messageIds: unknown[] = [];
  const stop = new AbortController();
  const ran: string[] = [];
  const began = new Map<string, number>();
  const barrier: { arrived: string[]; timedOut: boolean } = { arrived: [], timedOut: false };
  let release!: () => void;
  const allSix = new Promise<void>((resolve) => { release = resolve; });
  let barrierTimer: ReturnType<typeof setTimeout> | undefined;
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
      if (turn.userText === 'eight' || /^nine[0-4]-$/.test(turn.userText)) {
        barrier.arrived.push(turn.userText);
        if (barrier.arrived.length === 1) barrierTimer = setTimeout(() => { barrier.timedOut = true; release(); }, 1_000);
        if (new Set(barrier.arrived).size === 6) { clearTimeout(barrierTimer); release(); }
        await allSix;
      }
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
    ...more,
    transportFactory: async (handler) => {
      accept(handler);
      return { kind: 'websocket', address: 'loopback', close: async () => {} };
    },
  });
  const handler = await accepting;
  type Peer = { feed: WritableStreamDefaultWriter<Uint8Array>; closed: () => void };
  const sockets: Array<(disconnect: () => Promise<void>) => void> = [];
  const socket = Bun.serve<Peer | undefined>({
    port: 0, hostname: '127.0.0.1',
    fetch: (req, srv) => srv.upgrade(req, { data: undefined }) ? undefined : new Response('no', { status: 400 }),
    websocket: {
      open(ws) {
        const inbound = new TransformStream<Uint8Array, Uint8Array>();
        let closed!: () => void;
        const ended = new Promise<void>((resolve) => { closed = resolve; });
        ws.data = { feed: inbound.writable.getWriter(), closed };
        sockets.shift()?.(async () => { ws.close(); await ended; });
        void handler({
          readable: inbound.readable, writable: new WritableStream<Uint8Array>({ write: (chunk) => { ws.send(chunk); } }),
          peerId: crypto.randomUUID(), close: async () => ws.close(),
        });
      },
      message(ws, frame) {
        if (typeof frame === 'string') for (const line of frame.split('\n')) {
          if (!line) continue;
          const request = JSON.parse(line) as { method?: string; params?: { _meta?: { elanous?: { messageId?: unknown } } } };
          if (request.method === 'session/prompt') messageIds.push(request.params?._meta?.elanous?.messageId);
        }
        void ws.data!.feed.write(typeof frame === 'string' ? new TextEncoder().encode(frame) : new Uint8Array(frame));
      },
      close(ws) { ws.data?.closed(); void ws.data?.feed.close().catch(() => undefined); },
    },
  });
  const open: { close(): void }[] = [];
  try {
    return await use(async (sessionId) => {
      // Each window owns its own client and socket, as separate browser windows do.
      const client = new DaemonClient({ baseUrl: `http://127.0.0.1:${socket.port}`, token: '', provider: '' } as never);
      const connected = new Promise<() => Promise<void>>((resolve) => { sockets.push(resolve); });
      const connection = client.connectAcp(sessionId ? { sessionId } : undefined);
      open.push(connection);
      const id = await connection.ready;
      if (!id) throw new Error('the chat did not connect');
      return { connection, sessionId: id, disconnect: await connected };
    }, ran, began, messageIds, barrier);
  } finally {
    clearTimeout(barrierTimer);
    release();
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
  return withChat(async (open, ran, began, _messageIds, barrier) => {
    const a = await open();
    const b = await open(a.sessionId);
    const say = (at: typeof a, text: string, signal?: AbortSignal) =>
      settle(runChatTurnAcp(at.connection, text, { sessionId: at.sessionId } as never, signal ? { signal } : {}));

    // 1 — both windows send at once.
    const together = await Promise.all([say(a, 'one'), say(b, 'two')]);
    // 2 — Stop in the first window ends its answer; the message of the second window waits for the person (STOP-KEEPS-THE-WAITING-MESSAGES).
    const stopA = new AbortController();
    const stopped = say(a, 'three', stopA.signal);
    await wait(20);
    const after = say(b, 'four');
    await wait(20);
    stopA.abort();
    const stopFirst = [await stopped, await after];
    // 3 — Stop in the waiting window ends the running answer too, and its own message does not start.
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
    const firstFrom = Date.now();
    const [firstFree, ...free] = await Promise.all([say(a, 'eight').then((turn) => ({ ...turn, ms: Date.now() - firstFrom })), ...others.map(async (other, i) => { const from = Date.now(); const turn = await say(other, `nine${i}-`); return { ...turn, ms: Date.now() - from }; })]);
    // 6 — a tool that ignores Stop holds the chat for the grace only (5 s), not for its own 8 s. It ends while the next answer
    // is being written, and leaves no word and no tool card in that answer.
    const stopDeaf = new AbortController();
    void say(a, 'deaf', stopDeaf.signal);
    await wait(50);
    stopDeaf.abort();
    const from = Date.now();
    const afterDeaf = await say(b, 'ten');
    const heldMs = began.get('ten')! - from;
    return { together, stopFirst, stopWaiting, next, firstFree, free, afterDeaf, heldTooLong: heldMs > 6_500, ran, barrier };
  });
}

// Separate chat so the existing onceEach check still tests its original distinct messages.
async function playClosedWindow() {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let began!: () => void;
  const firstBegan = new Promise<void>((resolve) => { began = resolve; });
  const calls: string[] = [];
  return withChat(async (open, _ran, _began, messageIds) => {
    const a = await open();
    const b = await open(a.sessionId);
    const first = settle(runChatTurnAcp(a.connection, 'holding', { sessionId: a.sessionId } as never));
    await firstBegan;
    let waiting!: () => void;
    const isWaiting = new Promise<void>((resolve) => { waiting = resolve; });
    const queued = settle(runChatTurnAcp(b.connection, 'closed-window', { sessionId: b.sessionId } as never, {
      onWaiting: (value) => { if (value) waiting(); },
    }));
    await isWaiting;
    await b.disconnect();
    void queued;
    const reopened = await open(a.sessionId);
    let answer = '';
    let end!: () => void;
    const ended = new Promise<void>((resolve) => { end = resolve; });
    reopened.connection.on('sessionUpdate', (frame) => {
      const params = frame.params as { update?: { _meta?: { elanousTurn?: { phase?: string; text?: string } } } } | undefined;
      const turn = params?.update?._meta?.elanousTurn;
      if (turn?.phase === 'end' && turn.text?.startsWith('closed-window')) { answer = turn.text; end(); }
    });
    release();
    await first;
    await Promise.race([ended, wait(2_000)]);
    const count = calls.filter((text) => text === 'closed-window').length;
    // The same words entered intentionally in two new turns must not be collapsed.
    const intentional = await open();
    const answers: string[] = [];
    intentional.connection.on('sessionUpdate', (frame) => {
      const turn = (frame.params as { update?: { _meta?: { elanousTurn?: { phase?: string; text?: string } } } })?.update?._meta?.elanousTurn;
      if (turn?.phase === 'end' && typeof turn.text === 'string') answers.push(turn.text);
    });
    const from = messageIds.length;
    const one = await settle(runChatTurnAcp(intentional.connection, 'intentional', { sessionId: intentional.sessionId } as never));
    const two = await settle(runChatTurnAcp(intentional.connection, 'intentional', { sessionId: intentional.sessionId } as never));
    return { answer, count, intentionalCount: calls.filter((text) => text === 'intentional').length, answers, ids: messageIds.slice(from), one, two };
  }, { runTurn: async (turn) => {
    calls.push(turn.userText);
    if (turn.userText === 'holding') { began(); await gate; }
    await turn.push(whole(turn.userText));
  } });
}

async function playReconnect() {
  let begin!: () => void;
  let release!: () => void;
  const started = new Promise<void>((resolve) => { begin = resolve; });
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const calls: string[] = [];
  return withChat(async (open, _ran, _began, ids) => {
    const first = await open();
    const attempts: Promise<{ connection: typeof first.connection; sessionId: string; disconnect: () => Promise<void> }>[] = [];
    const answers: string[] = [];
    const reconnect = async () => {
      const next = open(first.sessionId);
      attempts.push(next);
      const connection = (await next).connection;
      connection.on('sessionUpdate', (frame) => {
        const turn = (frame.params as { update?: { _meta?: { elanousTurn?: { phase?: string; text?: string } } } })?.update?._meta?.elanousTurn;
        if (turn?.phase === 'end' && typeof turn.text === 'string') answers.push(turn.text);
      });
      return connection;
    };
    const answer = settle(runChatTurnAcp(first.connection, 'reconnect', { sessionId: first.sessionId } as never, { reconnect }));
    await started;
    await first.disconnect();
    for (let i = 0; i < 100 && ids.length < 2; i++) await wait(10);
    release();
    const result = await Promise.race([answer, wait(3_000).then(() => ({ text: '', end: 'timeout', tools: 0 }))]);
    return { result, ids, answers, attempts: attempts.length, calls: calls.length };
  }, { runTurn: async (turn) => { calls.push(turn.userText); begin(); await gate; await turn.push(whole(turn.userText)); } });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-ONE-ANSWER-AT-A-TIME',
  title: 'Two windows that write in one chat at once get two whole answers in order',
  async run(ctx) {
    setDebugEnabled(false); // the scene runner reads its result from stdout
    const seen = await play();
    const closed = await playClosedWindow();
    const reconnect = await playReconnect();
    const said = (turn: Turn | undefined, name: string) => turn?.text === whole(name) && turn.end === 'end_turn';
    const checks = {
      together: said(seen.together[0], 'one') && said(seen.together[1], 'two'),
      stopFirst: seen.stopFirst[0]?.end === 'cancelled' && seen.stopFirst[1]?.end === 'cancelled' && !seen.ran.includes('four'),
      stopWaiting: seen.stopWaiting[0]?.end === 'cancelled' && seen.stopWaiting[1]?.end === 'cancelled' && !seen.ran.includes('six'),
      afterFailure: said(seen.next, 'seven'),
      otherChat: seen.free.length === 5 && seen.free.every((turn, i) => said(turn, `nine${i}-`) && turn.ms < 2_000),
      firstOtherChat: said(seen.firstFree, 'eight') && seen.firstFree.ms < 2_000,
      sixConcurrent: !seen.barrier.timedOut && new Set(seen.barrier.arrived).size === 6,
      deafTool: !seen.heldTooLong && said(seen.afterDeaf, 'ten') && seen.afterDeaf.tools === 0 && seen.ran.at(-1) === 'late tool ended',
      onceEach: new Set(seen.ran).size === seen.ran.length,
    };
    const closedOk = closed.count === 1 && closed.answer === whole('closed-window');
    const intentionalOk = closed.ids.length === 2 && typeof closed.ids[0] === 'string' && typeof closed.ids[1] === 'string' && closed.ids[0] !== closed.ids[1] && closed.intentionalCount === 2 && said(closed.one, 'intentional') && said(closed.two, 'intentional') && JSON.stringify(closed.answers) === JSON.stringify([whole('intentional'), whole('intentional')]);
    ctx.recorder.event('chat.turn-order', { ...checks, closedOk, intentionalOk });
    const reconnectOk = reconnect.attempts === 1 && reconnect.calls === 1 && reconnect.ids.length === 2 && typeof reconnect.ids[0] === 'string' && reconnect.ids[0] === reconnect.ids[1] && said(reconnect.result, 'reconnect') && JSON.stringify(reconnect.answers) === JSON.stringify([whole('reconnect')]);
    const failures = [
      ...(!checks.sixConcurrent ? [`six chats: expected all six turns at the barrier before timeout; observed ${JSON.stringify(seen.barrier)}`] : []),
      ...(!checks.firstOtherChat ? [`first of six chats: expected whole answer ${JSON.stringify(whole('eight'))}, end_turn and under 2000ms; observed ${JSON.stringify(seen.firstFree)}`] : []),
      ...(!reconnectOk ? [`reconnect: expected one retry with the same message ID, one call and one whole answer; observed ${JSON.stringify(reconnect)}`] : []),
      ...(!closedOk ? [`closed window: expected one model call and whole answer ${JSON.stringify(whole('closed-window'))}; observed ${JSON.stringify(closed)}`] : []),
      ...(!intentionalOk ? [`intentional repeats: expected two model calls and two whole answers; observed ${JSON.stringify(closed)}`] : []),
    ];
    return Object.values(checks).every(Boolean) && failures.length === 0 ? { ok: true } : { ok: false, diff: [...failures, `existing checks expected all true; observed ${JSON.stringify({ checks, seen })}`].join('\n').slice(0, 2_000) };
  },
}];
