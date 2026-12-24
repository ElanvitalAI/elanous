// CHAT-FAILED-TOOL-SAYS-FAILED — a tool that did not do its work is shown as failed, never as done. The real chat client over a real
// loopback WebSocket into the real ACP server; the tool answers are the shapes the desktop browser tools give (values are made up).
// Then the same conversation is read back from what the ledger keeps, as after a restart of the app.
import type { AcpConnectionHandler } from '../../../acp/transport/index.js';
import { runAcpServer } from '../../../acp/server.js';
import { acpToolDenialResult } from '../../../acp/tool-approval.js';
import { noAnswer } from '../../../browser-shared/browser-agent-actions.js';
import { TOOL_FAILURE_WORDS, type ToolFailure } from '../../../acp/tool-outcome.js';
import { buildToolTraceMessage } from '../../../session/chat.js';
import { DaemonClient } from '../../../../apps/pwa/src/lib/daemon-client.js';
import { runChatTurnAcp } from '../../../../apps/pwa/src/lib/chat-runtime.js';
import { browserWidget } from '../../../../apps/pwa/src/lib/browser-activity.js';
import { restorableChatMessages } from '../../../../apps/pwa/src/lib/session-restore.js';
import { setDebugEnabled } from '../../../../apps/pwa/src/lib/debug.js';
import type { SimWorldScenario } from '../types.js';

const TOOL = 'desktop_browser_fill_credential';
const answer = (code: string, error: string) => ({ ok: false, code, error, output: `${TOOL} failed (${code}): ${error}` });
const CASES: readonly { say: string; result: unknown; shown: ToolFailure | null }[] = [
  { say: 'works', result: { ok: true, filled: true, host: 'site-a.example.test', output: 'filled' }, shown: null },
  { say: 'fails', result: answer('not-found', 'no password field on this page'), shown: 'failed' },
  { say: 'said-no', result: answer('consent-denied', 'the person did not allow the saved sign-in'), shown: 'denied' },
  // Silence is not a no: the question about a saved sign-in closed itself, and a command waited for a yes nobody gave.
  { say: 'no-reply', result: answer(noAnswer('the saved sign-in').code, noAnswer('the saved sign-in').message), shown: 'timeout' },
  { say: 'command-no', result: acpToolDenialResult('Bash', 'rejected'), shown: 'denied' },
  { say: 'command-no-reply', result: acpToolDenialResult('Bash', 'timeout'), shown: 'timeout' },
  { say: 'by-rule', result: answer('refused', 'the page is not in the allowed list'), shown: 'refused' },
  { say: 'too-slow', result: answer('timeout', 'the desktop app did not answer within 45000 ms'), shown: 'timeout' },
  { say: 'threw', result: { error: 'the bridge file is gone' }, shown: 'failed' },
  // Longer than the ledger keeps: the stored text is cut and can no longer be read as an answer.
  { say: 'long', result: { ...answer('not-found', 'no such field'), page: 'x'.repeat(9_000) }, shown: 'failed' },
];

async function play() {
  const stop = new AbortController();
  let accept!: (handler: AcpConnectionHandler) => void;
  const accepting = new Promise<AcpConnectionHandler>((resolve) => { accept = resolve; });
  const server = runAcpServer({
    shutdownSignal: stop.signal, toolApproval: 'off', hasSession: () => true,
    runTurn: async (turn) => {
      const found = CASES.find((c) => c.say === turn.userText)!;
      await turn.pushToolCall({ id: `call-${found.say}`, name: TOOL, args: {} });
      await turn.pushToolResult({ id: `call-${found.say}`, name: TOOL, result: found.result });
      await turn.push('That is all.');
    },
    transportFactory: async (handler) => { accept(handler); return { kind: 'websocket', address: 'loopback', close: async () => {} }; },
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
  const connection = new DaemonClient({ baseUrl: `http://127.0.0.1:${socket.port}`, token: '', provider: '' } as never).connectAcp();
  try {
    const sessionId = await connection.ready;
    if (!sessionId) throw new Error('the chat did not connect');
    const rows: { say: string; live: unknown; line: string | undefined; again: unknown }[] = [];
    const pill = (blocks: readonly { kind: string }[] | undefined) => blocks?.find((b) => b.kind === 'tool_use') as { status?: string; failure?: string } | undefined;
    for (const c of CASES) {
      const { message } = await runChatTurnAcp(connection, c.say, { sessionId } as never, {});
      const live = pill(message.blocks);
      const kept = JSON.parse(JSON.stringify(buildToolTraceMessage(TOOL, {}, c.result))) as never;
      const again = restorableChatMessages([kept, { role: 'assistant', content: 'That is all.' } as never], 0).map((m) => pill(m.blocks)).find(Boolean);
      rows.push({ say: c.say, live: { status: live?.status, failure: live?.failure }, line: browserWidget(message.blocks ?? [], false, Date.now())?.steps[0]?.text,
        again: { status: again?.status, failure: again?.failure } });
    }
    return rows;
  } finally {
    connection.close();
    await socket.stop(true);
    stop.abort();
    await server;
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-FAILED-TOOL-SAYS-FAILED',
  title: 'A tool that failed, was refused or gave no answer in time is never shown as done',
  async run(ctx) {
    setDebugEnabled(false); // the scene runner reads its result from stdout
    const rows = await play();
    const wrong = CASES.flatMap((c, i) => {
      const want = JSON.stringify(c.shown ? { status: 'error', failure: c.shown } : { status: 'done' });
      const row = rows[i]!;
      const line = `Sign in with a saved sign-in${c.shown ? ` · ${TOOL_FAILURE_WORDS[c.shown]}` : ''}`;
      return JSON.stringify(row.live) === want && JSON.stringify(row.again) === want && row.line === line ? [] : [{ want, line, row }];
    });
    ctx.recorder.event('chat.failed-tool', { cases: rows.length, wrong: wrong.length });
    return wrong.length ? { ok: false, diff: JSON.stringify(wrong).slice(0, 2_000) } : { ok: true };
  },
}];
