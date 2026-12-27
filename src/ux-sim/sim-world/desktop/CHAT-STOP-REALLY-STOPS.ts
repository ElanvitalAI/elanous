// CHAT-STOP-REALLY-STOPS — pressing Stop in the chat ends the running answer. Real chat client (DaemonClient · runChatTurnAcp)
// over a real loopback WebSocket into the real ACP server and the real daemon turn. Only the model is synthetic: it asks for one
// real shell command that runs for 2 s and then leaves a file. Stop is pressed while that command runs: the turn must end as
// cancelled within 1 s, the command must die (no file) and the next message must be answered. The second run presses Stop the way
// an app up to 0.4.24 does (a request with an id).
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { AcpConnectionHandler } from '../../../acp/transport/index.js';
import { runAcpServer } from '../../../acp/server.js';
import { DaemonSessionHistory, createDaemonRunTurn } from '../../../boot/daemon-runtime.js';
import { DaemonClient } from '../../../../apps/pwa/src/lib/daemon-client.js';
import { runChatTurnAcp } from '../../../../apps/pwa/src/lib/chat-runtime.js';
import { setDebugEnabled } from '../../../../apps/pwa/src/lib/debug.js';
import type { SimWorldScenario } from '../types.js';

const LIMIT_MS = 1_000;
const TOOL_SECONDS = 2;
const OLD_STOP_ID = 'older-stop';
const wait = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

/** now · older = an app up to 0.4.24 · lesson = the small model that writes the after-turn lesson is slow · question = an approval card is up
 *  · writing = no command: the answer itself is being written, by a brain that does not look at its stop signal (6 s of text). */
type StopCase = 'now' | 'older' | 'lesson' | 'question' | 'writing';

async function pressStop(root: string, kind: StopCase) {
  const olderApp = kind === 'older';
  const cwd = join(root, kind);
  mkdirSync(cwd, { recursive: true });
  const leftBehind = join(cwd, 'the-command-finished');
  const env = {
    ELANOUS_TEST_FAKE_LLM: '1',
    ELANOUS_TEST_FAKE_LLM_TOOL_CALL: JSON.stringify({ when: 'RUN-SLOW', name: 'Bash', args: { command: `sleep ${TOOL_SECONDS} && touch the-command-finished` } }),
    ELANOUS_TEST_FAKE_LLM_RESPONSE: kind === 'writing' ? 'word '.repeat(60) : 'Done.',
    ELANOUS_TEST_FAKE_LLM_CHUNK_SIZE: '5',
    ELANOUS_TEST_FAKE_LLM_CHUNK_DELAY_MS: kind === 'writing' ? '100' : '0',
    ELANOUS_TEST_FAKE_LLM_DELAY_MS: kind === 'lesson' ? '4000' : '0',
    ELANOUS_TEST_FAKE_LLM_DELAY_WHEN: 'signature=',
  };
  const saved = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  const stop = new AbortController();
  let accept!: (handler: AcpConnectionHandler) => void;
  const accepting = new Promise<AcpConnectionHandler>((resolve) => { accept = resolve; });
  const history = new DaemonSessionHistory();
  const server = runAcpServer({
    shutdownSignal: stop.signal,
    toolApproval: kind === 'question' ? 'ask' : 'off',
    runTurn: createDaemonRunTurn(history, { tools: 'chat', toolCwd: cwd }),
    transportFactory: async (handler) => {
      accept(handler);
      return { kind: 'websocket', address: 'loopback', close: async () => {} };
    },
  });
  const handler = await accepting;
  let oldReply: { error?: unknown } | null = null as { error?: unknown } | null;
  type Peer = { feed: WritableStreamDefaultWriter<Uint8Array>; closed: Promise<void> };
  const socket = Bun.serve<Peer | undefined>({
    port: 0, hostname: '127.0.0.1',
    fetch: (req, srv) => srv.upgrade(req, { data: undefined }) ? undefined : new Response('no', { status: 400 }),
    websocket: {
      open(ws) {
        const inbound = new TransformStream<Uint8Array, Uint8Array>();
        const writable = new WritableStream<Uint8Array>({ write: (chunk) => {
          for (const line of new TextDecoder().decode(chunk).split('\n').filter((row) => row.includes(OLD_STOP_ID))) oldReply = JSON.parse(line) as typeof oldReply;
          ws.send(chunk);
        } });
        ws.data = {
          feed: inbound.writable.getWriter(),
          closed: Promise.resolve(handler({ readable: inbound.readable, writable, peerId: 'chat', close: async () => ws.close() })),
        };
      },
      message(ws, frame) {
        const text = typeof frame === 'string' ? frame : new TextDecoder().decode(frame);
        void ws.data!.feed.write(new TextEncoder().encode(olderApp ? asOlderApp(text) : text));
      },
      close(ws) { void ws.data?.feed.close().catch(() => undefined); },
    },
  });
  const client = new DaemonClient({ baseUrl: `http://127.0.0.1:${socket.port}`, token: '', provider: '' } as never);
  const connection = client.connectAcp();
  try {
    const sessionId = await connection.ready;
    if (!sessionId) throw new Error('the chat did not connect');
    const button = new AbortController();
    let pressedAt = 0;
    const press = () => { if (pressedAt) return; pressedAt = Date.now(); button.abort(); };
    // Nobody answers the card, as when another window or an older app shows it.
    connection.onRequest('session/request_permission', () => { setTimeout(press, 50); return new Promise(() => {}); });
    let shown = 0;
    const outcome = await runChatTurnAcp(connection, kind === 'writing' ? 'Write something long' : 'RUN-SLOW please', { sessionId } as never, {
      signal: button.signal,
      onPartial: (full) => { shown = full.length; if (kind === 'writing' && full.length >= 20) press(); },
      onPartialBlocks: (blocks) => {
        if (kind !== 'question' && blocks.some((block) => block.kind === 'tool_use' && block.status === 'running')) press();
      },
    });
    const stopMs = Date.now() - pressedAt;
    const lettersAtStop = shown;
    process.env.ELANOUS_TEST_FAKE_LLM_CHUNK_DELAY_MS = '0';
    const next = await runChatTurnAcp(connection, 'And now something short', { sessionId } as never);
    if (pressedAt) await wait(Math.max(0, TOOL_SECONDS * 1_000 + 500 - (Date.now() - pressedAt)));
    return {
      pressed: pressedAt > 0, endedAs: outcome.message.meta?.stopReason, withinLimit: stopMs <= LIMIT_MS,
      commandFinished: existsSync(leftBehind), nextAnswered: next.message.meta?.stopReason === 'end_turn' && next.message.text.length > 0,
      ...(kind === 'writing' ? { wroteToTheEnd: lettersAtStop >= 300 } : {}),
      requestAccepted: !olderApp || (oldReply !== null && oldReply.error === undefined),
      stopMs,
    };
  } finally {
    connection.close();
    await socket.stop(true);
    stop.abort();
    await server;
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  }
}

/** What an app up to 0.4.24 puts on the wire for Stop: the same frame with an id, so it asks for a reply. */
function asOlderApp(text: string): string {
  const frame = JSON.parse(text) as { method?: string };
  return frame.method === 'session/cancel' ? `${JSON.stringify({ ...frame, id: OLD_STOP_ID })}\n` : text;
}

async function judge(ctx: Parameters<SimWorldScenario['run']>[0], kinds: readonly StopCase[]) {
  setDebugEnabled(false); // the scene runner reads its result from stdout
  const runs = [];
  for (const kind of kinds) runs.push({ kind, ...await pressStop(ctx.universeRoot, kind) });
  const ok = runs.every((run) => run.pressed && run.endedAs === 'cancelled' && run.withinLimit
    && !run.commandFinished && run.nextAnswered && run.requestAccepted && !run.wroteToTheEnd);
  // The exact milliseconds stay out of the recorded event: they differ from run to run.
  ctx.recorder.event('chat.stop', { runs: runs.map(({ stopMs: _ms, ...run }) => run) });
  if (kinds.includes('question')) {
    const noStart = await checkApprovalToolNeverStarts(ctx.universeRoot);
    ctx.recorder.event('chat.stop.approval_no_start', noStart.recorded);
    if (ok && !noStart.ok) return { ok: false as const, diff: noStart.diff };
  }
  return ok ? { ok: true as const } : { ok: false as const, diff: JSON.stringify(runs) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-STOP-REALLY-STOPS',
  title: 'Stop in the chat ends the running answer, from this app and from an older one',
  run: (ctx) => judge(ctx, ['now', 'older']),
}, {
  id: 'CHAT-STOP-ENDS-THE-TURN',
  title: 'After Stop the chat is free at once: no wait for the after-turn lesson and none for an approval card',
  run: (ctx) => judge(ctx, ['lesson', 'question']),
}, {
  id: 'CHAT-STOP-WHILE-WRITING',
  title: 'Stop ends an answer that is being written, also when the brain goes on after its stop signal',
  run: (ctx) => judge(ctx, ['writing']),
}];

async function checkApprovalToolNeverStarts(root: string) {
  const cwd = join(root, 'question-not-started');
  mkdirSync(cwd, { recursive: true });
  const started = join(cwd, 'the-command-started');
  const finished = join(cwd, 'the-command-finished');
  const env = {
    ELANOUS_TEST_FAKE_LLM: '1',
    ELANOUS_TEST_FAKE_LLM_TOOL_CALL: JSON.stringify({
      when: 'RUN-SLOW',
      name: 'Bash',
      args: { command: `touch the-command-started && sleep ${TOOL_SECONDS} && touch the-command-finished` },
    }),
    ELANOUS_TEST_FAKE_LLM_RESPONSE: 'Done.',
    ELANOUS_TEST_FAKE_LLM_CHUNK_SIZE: '5',
    ELANOUS_TEST_FAKE_LLM_CHUNK_DELAY_MS: '0',
    ELANOUS_TEST_FAKE_LLM_DELAY_MS: '0',
    ELANOUS_TEST_FAKE_LLM_DELAY_WHEN: 'signature=',
  };
  const saved = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  const stop = new AbortController();
  let accept!: (handler: AcpConnectionHandler) => void;
  const accepting = new Promise<AcpConnectionHandler>((resolve) => { accept = resolve; });
  const history = new DaemonSessionHistory();
  const server = runAcpServer({
    shutdownSignal: stop.signal,
    toolApproval: 'ask',
    runTurn: createDaemonRunTurn(history, { tools: 'chat', toolCwd: cwd }),
    transportFactory: async (handler) => {
      accept(handler);
      return { kind: 'websocket', address: 'loopback', close: async () => {} };
    },
  });
  let socket: ReturnType<typeof Bun.serve> | undefined;
  let connection: ReturnType<DaemonClient['connectAcp']> | undefined;
  try {
    const handler = await accepting;
    type Peer = { feed: WritableStreamDefaultWriter<Uint8Array>; closed: Promise<void> };
    socket = Bun.serve<Peer | undefined>({
      port: 0, hostname: '127.0.0.1',
      fetch: (req, srv) => srv.upgrade(req, { data: undefined }) ? undefined : new Response('no', { status: 400 }),
      websocket: {
        open(ws) {
          const inbound = new TransformStream<Uint8Array, Uint8Array>();
          const writable = new WritableStream<Uint8Array>({ write: (chunk) => { ws.send(chunk); } });
          ws.data = {
            feed: inbound.writable.getWriter(),
            closed: Promise.resolve(handler({ readable: inbound.readable, writable, peerId: 'chat', close: async () => ws.close() })),
          };
        },
        message(ws, frame) {
          const text = typeof frame === 'string' ? frame : new TextDecoder().decode(frame);
          void ws.data!.feed.write(new TextEncoder().encode(text));
        },
        close(ws) { void ws.data?.feed.close().catch(() => undefined); },
      },
    });
    const client = new DaemonClient({ baseUrl: `http://127.0.0.1:${socket.port}`, token: '', provider: '' } as never);
    connection = client.connectAcp();
    const sessionId = await connection.ready;
    if (!sessionId) throw new Error('the chat did not connect');
    const button = new AbortController();
    let pressedAt = 0;
    const press = () => { if (pressedAt) return; pressedAt = Date.now(); button.abort(); };
    connection.onRequest('session/request_permission', () => { setTimeout(press, 50); return new Promise(() => {}); });
    const outcome = await runChatTurnAcp(connection, 'RUN-SLOW please', { sessionId } as never, {
      signal: button.signal,
    });
    const stopMs = Date.now() - pressedAt;
    const next = await runChatTurnAcp(connection, 'And now something short', { sessionId } as never);
    await wait(200);
    const expected = {
      pressed: true,
      endedAs: 'cancelled',
      withinLimit: true,
      commandStarted: false,
      commandFinished: false,
      nextAnswered: true,
    };
    const recorded = {
      pressed: pressedAt > 0,
      endedAs: outcome.message.meta?.stopReason,
      withinLimit: stopMs <= LIMIT_MS,
      commandStarted: existsSync(started),
      commandFinished: existsSync(finished),
      nextAnswered: next.message.meta?.stopReason === 'end_turn' && next.message.text.length > 0,
    };
    const ok = recorded.pressed && recorded.endedAs === expected.endedAs && recorded.withinLimit
      && !recorded.commandStarted && !recorded.commandFinished && recorded.nextAnswered;
    return {
      ok,
      recorded,
      diff: JSON.stringify({ expected, observed: { ...recorded, stopMs } }),
    };
  } finally {
    connection?.close();
    if (socket) await socket.stop(true);
    stop.abort();
    await server;
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  }
}
