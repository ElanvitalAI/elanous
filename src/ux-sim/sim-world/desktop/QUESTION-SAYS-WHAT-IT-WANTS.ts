// QUESTION-SAYS-WHAT-IT-WANTS — a command the computer stopped is asked about in the words the computer found: from the reason of the stop,
// through the real chat server and the real connection, onto the card a person sees. A command that cannot leave the computer stands behind the ⋯.
import { strict as assert } from 'node:assert';
import { createRequire } from 'node:module';
import { runAcpServer } from '../../../acp/server.js';
import type { AcpConnectionHandler } from '../../../acp/transport/index.js';
import { DaemonClient } from '../../../../apps/pwa/src/lib/daemon-client.js';
import { useToolApproval } from '../../../../apps/pwa/src/components/tool-approval/use-tool-approval.js';
import type { AcpConnection } from '../../../../apps/pwa/src/lib/daemon-client.js';
import { setDebugEnabled } from '../../../../apps/pwa/src/lib/debug.js';
import { ToolApprovalSheet } from '../../../../apps/pwa/src/components/tool-approval/ToolApprovalSheet.js';
import { askAtOnce, closedPlaceRefusal, type AskWords } from '../../../shell-primitive/closed-place.js';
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
  id: 'QUESTION-SAYS-WHAT-IT-WANTS',
  title: 'The card says what a stopped command wants to do, in the language of the screen, and one press shows the command',
  async run(ctx) {
    setDebugEnabled(false);
    const command = 'python3 -c "import urllib.request as u; u.urlopen(chr(104))"';
    const stopped: { command: string; plain: AskWords | null; ko: string; en: string; /** It can leave the computer: read without a press. */ open?: true; /** Named in the sentence, the command folded right under it. */ fold?: true }[] = [
      { command, plain: closedPlaceRefusal(command, { exitCode: 1, stderr: 'nodename nor servname provided' }), ko: '인터넷으로 보내거나 받으려고 해요', en: 'It wants to send or fetch over the internet', open: true },
      { command: 'python3 make.py', plain: closedPlaceRefusal('python3 make.py', { exitCode: 1, stderr: "PermissionError: [Errno 1] Operation not permitted: '/work/plan.txt'" }), ko: '파일을 바꾸려고 해요: /work/plan.txt', en: 'It wants to change something on this computer: /work/plan.txt' },
      { command: 'open notes', plain: askAtOnce('open notes', false), ko: '다른 프로그램이나 컴퓨터 설정을 건드리려고 해요', en: 'It wants to control another program or a setting of this computer' },
      { command: 'p=/work/empty.txt; if [ -f "$p" ]; then rm -- "$p"; fi', plain: null, ko: 'empty.txt 파일을 지웁니다. 되돌릴 수 없어요.', en: 'It deletes the file empty.txt. This cannot be undone.', fold: true },
      { command: 'rm *.txt', plain: null, ko: '이 컴퓨터에서 무언가를 바꾸거나 지울 수 있는 명령을 실행합니다. 되돌리지 못할 수 있어요.', en: 'It runs a command on this computer that can change or delete something for good.', open: true },
    ];
    const abort = new AbortController();
    let accept!: (handler: AcpConnectionHandler) => void;
    const accepted = new Promise<AcpConnectionHandler>(resolve => { accept = resolve; });
    const answers: unknown[] = [];
    const server = runAcpServer({
      shutdownSignal: abort.signal,
      hasSession: () => true,
      transportFactory: async handler => { accept(handler); return { kind: 'websocket', address: 'loopback', close: async () => {} }; },
      runTurn: async turn => {
        for (const [index, one] of stopped.entries()) {
          answers.push(await turn.requestApproval({ toolCallId: `ask-${index}`, toolName: 'Bash', toolArgs: { command: one.command }, ...(one.plain ? { plain: one.plain } : {}) }));
        }
      },
    });
    const handler = await accepted;
    type Peer = { feed: WritableStreamDefaultWriter<Uint8Array> };
    const socket = Bun.serve<Peer | undefined>({
      port: 0, hostname: '127.0.0.1',
      fetch: (req, srv) => srv.upgrade(req, { data: undefined }) ? undefined : new Response('no', { status: 400 }),
      websocket: {
        open(ws) {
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
    const language = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const speak = (tag: string) => Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: tag, userAgent: 'iPhone', platform: 'iPhone' } });
    reactGlobal.IS_REACT_ACT_ENVIRONMENT = true;
    const connections: AcpConnection[] = [], trees: { unmount(): void }[] = [];
    try {
      const connection = client.connectAcp(); connections.push(connection);
      const sessionId = await connection.ready;
      assert.ok(sessionId);
      let card!: ReturnType<typeof useToolApproval>;
      function Page() {
        card = useToolApproval({ acp: connection, sessionId });
        return createElement(ToolApprovalSheet, { request: card.pendingRequest, receivedAt: card.receivedAt, onChoose: card.choose, onCancel: card.cancel });
      }
      type Node = { props: Record<string, any>; findAll(match: (node: Node) => boolean): Node[] };
      let page!: { root: Node; toJSON(): unknown; unmount(): void };
      const read = async (tag: string) => {
        speak(tag);
        await act(async () => { page?.unmount(); });
        await act(async () => { page = create(createElement(ToolApprovalSheet, { request: card.pendingRequest, receivedAt: card.receivedAt, onChoose: card.choose, onCancel: card.cancel })); });
        const sentence = page.root.findAll(node => node.props['data-el'] === 'tool-approval.plain')[0]?.props.children;
        const folded = JSON.stringify(page.toJSON()), under = page.root.findAll(node => node.props['data-el'] === 'tool-approval.details')[0];
        await act(async () => { page.root.findAll(node => node.props['data-el'] === 'tool-approval.more')[0]!.props.onClick(); });
        return { sentence, folded, under: under && !under.props.open, exact: page.root.findAll(node => node.props['data-el'] === 'tool-approval.exact').map(node => node.props.children)[0] };
      };
      await act(async () => { trees.push(create(createElement(Page))); });
      const turn = connection.send('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'go' }] }).catch(() => undefined);
      for (const [index, one] of stopped.entries()) {
        await until(() => card.pendingRequest?.toolCall.toolCallId === `ask-${index}`, `question ${index} did not appear`);
        for (const [tag, wanted] of [['ko-KR', one.ko], ['en-US', one.en]] as const) {
          const seen = await read(tag);
          assert.equal(seen.sentence, wanted);
          assert.equal(!!seen.under, !!one.fold, 'the command of a named deletion is folded right under the sentence');
          assert.equal(seen.folded.includes(JSON.stringify(one.command).slice(1, -1)) && !seen.under, !!one.open, 'only a command that can leave the computer is read without a press');
          assert.equal(seen.exact, one.command);
        }
        await act(async () => { card.choose(card.pendingRequest!, 'reject_once'); });
      }
      await turn;
      assert.equal(answers.length, stopped.length);
      ctx.recorder.event('chat.question.plain', { questions: stopped.length, languages: 2 });
      await act(async () => { page.unmount(); });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: error instanceof Error ? error.message : String(error) };
    } finally {
      for (const tree of trees) await act(async () => { tree.unmount(); });
      reactGlobal.IS_REACT_ACT_ENVIRONMENT = previous;
      if (language) Object.defineProperty(globalThis, 'navigator', language); else delete (globalThis as { navigator?: unknown }).navigator;
      for (const connection of connections) connection.close();
      await socket.stop(true); abort.abort(); await server;
    }
  },
}];
