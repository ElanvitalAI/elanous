// FIRST-LINE-MAKES-A-WORKING-BOOKING-PAGE — #56621: the first desktop line is drafted by the real entry door,
// then the real daemon chat uses PagePart to make a page before the real works door accepts a visitor's booking.
// The model is synthetic only at its answer/tool-call boundary; no page exists in either fresh chat session.
import { strict as assert } from 'node:assert';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createDaemonRunTurn, DaemonSessionHistory } from '../../../boot/daemon-runtime.js';
import type { AcpTurnContext } from '../../../acp/server.js';
import { createSession } from '../../../session/index.js';
import { handleCopilot } from '../../../nexus/api/copilot-route.js';
import { draftDoneWhen, noFolderWorld } from '../../../copilot/entry-draft.js';
import { loadCopilotPolicy } from '../../../copilot/goal.js';
import { handleWorks } from '../../../nexus/api/works-route.js';
import { pageOfChat } from '../../../works/chat-part.js';
import { readPage, readWork } from '../../../works/works.js';
import { slotsFor, type BookingPart, type RequestPart } from '../../../works/parts.js';
import { runChatTurnAcp } from '../../../../apps/pwa/src/lib/chat-runtime.js';
import type { AcpConnection, AcpFrame, AcpFrameHandler } from '../../../../apps/pwa/src/lib/daemon-client.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const PAGE = '<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>부스 예약</title></head><body><main><h1>우리 부스</h1><p>전시에서 만나요.</p></main></body></html>';
const BOOKING_LINE = '부스 예약 홈페이지 만들어 줘';
const SIGNUP_LINE = '모임 신청 받는 페이지 만들어 줘';

function textOf(blocks: readonly unknown[]): string {
  return blocks.map((block) => JSON.stringify(block)).join('\n');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FIRST-LINE-MAKES-A-WORKING-BOOKING-PAGE',
  title: 'The first booking line makes a page, takes a visitor booking, and shows it to its owner',
  async run(ctx) {
    // Instance paths are captured at module load. Keep the daemon and its work inbox in a child
    // whose HOME and explicit state root are both fresh, as the shipped chat scene does.
    if (!process.env.ELANOUS_FIRST_LINE_SCENE_CHILD) {
      const root = mkdtempSync(join(tmpdir(), 'first-line-booking-sim-'));
      const home = join(root, 'home');
      const resultFile = join(root, 'result.json');
      mkdirSync(home);
      try {
        const script = `
          import { writeFileSync } from 'node:fs';
          const { simWorldScenarios } = await import(${JSON.stringify(import.meta.url)});
          const events = [];
          const result = await simWorldScenarios[0].run({ universeRoot: process.env.ELANOUS_STATE_DIR, recorder: { event: (...args) => events.push(args) } });
          writeFileSync(process.env.ELANOUS_FIRST_LINE_RESULT, JSON.stringify({ result, events }));
        `;
        const child = Bun.spawn({ cmd: [process.execPath, '-e', script], env: {
          ...process.env, HOME: home, USERPROFILE: home, CONATUS_DATA_DIR: join(root, 'conatus'),
          ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_CONFIG_DIR: root,
          ELANOUS_SESSION_ROOT: join(root, 'sessions'), ELANOUS_FIRST_LINE_SCENE_CHILD: '1', ELANOUS_FIRST_LINE_RESULT: resultFile,
        }, stdout: 'pipe', stderr: 'pipe' });
        const [exitCode, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
        if (exitCode !== 0) throw new Error(`isolated first-line scene failed (${exitCode}): ${stderr || stdout}`);
        const payload = JSON.parse(readFileSync(resultFile, 'utf8')) as { result: SimWorldScenarioOutcome; events: [string, Record<string, unknown>][] };
        for (const [name, data] of payload.events) ctx.recorder.event(name, data);
        return payload.result;
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }

    const stateRoot = process.env.ELANOUS_STATE_DIR!;
    const env = {
      ELANOUS_STATE_DIR: stateRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_CONFIG_DIR: stateRoot,
      ELANOUS_SESSION_ROOT: join(stateRoot, 'sessions'), ELANOUS_TEST_FAKE_LLM: '1',
      ELANOUS_TEST_FAKE_LLM_RESPONSE: '완료했습니다.', TZ: 'UTC',
    };
    const saved = Object.fromEntries([...Object.keys(env), 'ELANOUS_TEST_FAKE_LLM_TOOL_CALL'].map((key) => [key, process.env[key]]));
    Object.assign(process.env, env);
    try {
      // Step 1: this is the actual /v1/copilot/draft door. The booking and sign-up words
      // are classified before the model port, so all six lines must leave calls at zero.
      const policy = loadCopilotPolicy();
      let draftModelCalls = 0;
      const draftDeps = {
        authorize: () => true, stateRoot, modes: () => [],
        start: async () => undefined,
        draft: (line: string) => draftDoneWhen(line, {
          policy, world: noFolderWorld(),
          llm: async () => { draftModelCalls += 1; return JSON.stringify({ doneWhen: [{ kind: 'file', path: 'a.md', why: 'x' }, { kind: 'file', path: 'b.md', why: 'y' }, { kind: 'file', path: 'c.md', why: 'z' }], deliverable: 'answer', questions: [] }); },
        }),
      };
      const draftLines = [BOOKING_LINE, '우리 가게 예약 페이지 만들어 줘', '모임 신청 받는 페이지 만들어 줘', '문의 받을 수 있는 홈페이지 만들어 줘', 'Make a booking page for my booth', 'Make a page that takes sign-ups for our meetup'];
      const workLines = ['케이크 주문 앱 만들어 줘', 'Make a site that takes orders', '홈페이지 만들어 줘'];
      const draftVerdicts: Record<string, string> = {};
      for (const line of [...draftLines, ...workLines]) {
        const before = draftModelCalls;
        const response = await handleCopilot(new Request('http://desktop/v1/copilot/draft', { method: 'POST', body: JSON.stringify({ goal: line }) }), draftDeps);
        assert.equal(response.status, 200);
        const answer = await response.json() as { kind: string };
        draftVerdicts[line] = answer.kind;
        if (draftLines.includes(line)) assert.equal(draftModelCalls, before, `${line} asked the model`);
      }
      assert.deepEqual(draftLines.map((line) => draftVerdicts[line]), draftLines.map(() => 'chat'));
      assert.deepEqual(workLines.map((line) => draftVerdicts[line]), workLines.map(() => 'goal'));
      assert.equal(draftModelCalls, workLines.length);

      const history = new DaemonSessionHistory();
      const run = createDaemonRunTurn(history, { tools: 'chat', toolCwd: stateRoot });
      async function chat(line: string, sessionId: string, kind: 'booking' | 'request', title: string) {
        const html = kind === 'booking' ? PAGE : PAGE.replaceAll('부스', '모임');
        process.env.ELANOUS_TEST_FAKE_LLM_TOOL_CALL = JSON.stringify({ when: line, name: 'PagePart', args: { kind, title, html } });
        const session = createSession();
        assert.equal(pageOfChat(history.get(session.id)), null, `${sessionId} must start without a page`);
        const results: Array<{ name: string; result: unknown }> = [];
        let listener: AcpFrameHandler | undefined;
        const emit = (update: Record<string, unknown>) => listener?.({ kind: 'sessionUpdate', method: 'session/update', params: { sessionId: session.id, update } } as AcpFrame);
        const noop = async () => {};
        const acp = {
          on: (_kind: string, cb: AcpFrameHandler) => { listener = cb; return () => { listener = undefined; }; },
          send: async (method: string, params: { sessionId: string; prompt: Array<{ type: string; text: string }> }) => {
            assert.equal(method, 'session/prompt');
            await run({ sessionId: params.sessionId, cwd: stateRoot, codexArgs: [], userText: line, promptBlocks: params.prompt, audience: 'operator', isAborted: () => false,
              push: async (chunk) => emit({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: chunk } }),
              pushWithMeta: async (chunk, meta) => emit({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: chunk }, _meta: meta }),
              pushToolCall: async (call) => emit({ sessionUpdate: 'tool_call', toolCallId: call.id, title: call.name }),
              pushToolResult: async (call) => { results.push(call); emit({ sessionUpdate: 'tool_call_update', toolCallId: call.id, status: 'completed', rawOutput: call.result }); },
              pushSessionUpdate: noop, pushUsage: noop, requestApproval: async () => 'allow-once' } as AcpTurnContext);
            return { stopReason: 'end_turn' };
          },
        } as unknown as AcpConnection;
        const turn = await runChatTurnAcp(acp, line, { sessionId: session.id, provider: '', client: {} as never, setSessionId: () => {} });
        const pagePart = results.find((item) => item.name === 'PagePart');
        assert.ok(pagePart, `${line} did not call PagePart`);
        const result = pagePart.result as { workId?: string };
        assert.ok(result.workId, `${line} did not save a work: ${JSON.stringify(pagePart.result)}`);
        assert.match(textOf(turn.message.blocks ?? []), new RegExp(`elanous-work\\\\n${result.workId}\\\\n`));
        return { id: result.workId, blocks: turn.message.blocks ?? [] };
      }

      // Step 2: both fresh sessions start with no page. A real PagePart call saves the
      // whole page and puts its work block in the returned chat message.
      const bookingChat = await chat(BOOKING_LINE, 'booking-chat', 'booking', '부스 예약');
      const bookingWork = readWork(stateRoot, bookingChat.id)!;
      assert.equal(bookingWork.parts.length, 1);
      assert.equal(bookingWork.parts[0]!.kind, 'booking');
      assert.match(readPage(stateRoot, bookingChat.id), new RegExp(`data-part="${bookingWork.parts[0]!.id}"`));

      const signupChat = await chat(SIGNUP_LINE, 'signup-chat', 'request', '모임 신청');
      const signupWork = readWork(stateRoot, signupChat.id)!;
      assert.equal(signupWork.parts.length, 1);
      assert.equal(signupWork.parts[0]!.kind, 'request');
      assert.match(readPage(stateRoot, signupChat.id), new RegExp(`data-part="${signupWork.parts[0]!.id}"`));

      // Step 3: use the same route the page uses. The owner can read one saved row;
      // the second visitor is refused for the already-held time.
      const call = async (method: string, path: string, body?: unknown, owner = true) => {
        const response = await handleWorks(new Request(`http://desktop/v1/works${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), { authorize: () => owner, root: stateRoot });
        return { status: response.status, body: await response.json() as Record<string, any> };
      };
      const bookingPart = bookingWork.parts[0] as BookingPart;
      const day = Array.from({ length: 8 }, (_, i) => new Date(Date.now() + (i + 2) * 86_400_000).toISOString().slice(0, 10)).find((d) => new Date(`${d}T00:00:00Z`).getUTCDay() === 1)!;
      const slots = slotsFor(bookingPart, bookingPart.services[0]!.id, day, '14:00', bookingPart.resources[0]!);
      assert.ok(slots?.length, 'the saved booking part has no available slot');
      const sendBooking = (id: string) => call('POST', `/${bookingChat.id}/parts/${bookingPart.id}/send`, { id, content: { service: bookingPart.services[0]!.id, fields: { name: id, phone: '01012345678' } }, slots });
      const bookingAnswers = (await Promise.all([sendBooking('visitor-1'), sendBooking('visitor-2')])).map((answer) => answer.body.answer).sort();
      assert.deepEqual(bookingAnswers, ['done', 'taken']);
      const bookingEntries = (await call('GET', `/${bookingChat.id}/entries`)).body.entries as Array<{ id: string; part: string; slots: string[] }>;
      assert.equal(bookingEntries.length, 1);
      assert.ok(['visitor-1', 'visitor-2'].includes(bookingEntries[0]!.id));
      assert.equal(bookingEntries[0]!.part, bookingPart.id);
      assert.deepEqual(bookingEntries[0]!.slots, slots);
      assert.equal((await call('GET', `/${bookingChat.id}/entries`, undefined, false)).status, 401);

      const signupPart = signupWork.parts[0] as RequestPart;
      const signup = await call('POST', `/${signupChat.id}/parts/${signupPart.id}/send`, { id: 'signup-1', content: { fields: { name: '민지', phone: '01012345678', message: '참석합니다' } }, slots: [] });
      assert.equal(signup.body.answer, 'done');
      const signupEntries = (await call('GET', `/${signupChat.id}/entries`)).body.entries as Array<{ id: string; part: string }>;
      assert.equal(signupEntries.length, 1);
      assert.deepEqual([signupEntries[0]!.id, signupEntries[0]!.part], ['signup-1', signupPart.id]);

      // E2: even with no page in a new chat, app_build is refused before any app
      // route can make a folder, and the tool result names PagePart as the route.
      const appChat = await chatAppBuild(run, history, stateRoot);
      assert.match(appChat, /Not started: PagePart/);
      assert.equal(readWork(stateRoot, bookingChat.id)!.parts.length, 1);

      ctx.recorder.event('first-line.booking-page', {
        draftVerdicts, draftModelCalls, bookingWork: bookingChat.id, bookingPart: bookingWork.parts[0]!.kind,
        bookingAnswers, bookingEntries: bookingEntries.length, signupPart: signupWork.parts[0]!.kind, signupEntries: signupEntries.length,
        appBuildRefusal: appChat,
      });
      return { ok: true };
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
    }
  },
}];

async function chatAppBuild(run: ReturnType<typeof createDaemonRunTurn>, history: DaemonSessionHistory, root: string): Promise<string> {
  process.env.ELANOUS_TEST_FAKE_LLM_TOOL_CALL = JSON.stringify({ when: BOOKING_LINE, name: 'app_build', args: { ask: BOOKING_LINE } });
  process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE = 'PagePart를 사용해야 합니다.';
  const session = createSession();
  assert.equal(pageOfChat(history.get(session.id)), null);
  const appDirs = [join(root, 'apps'), join(root, 'nexus', 'apps')];
  const listing = () => appDirs.map((dir) => existsSync(dir) ? readdirSync(dir).sort() : []);
  const before = listing();
  let toolResult: unknown;
  const noop = async () => {};
  const acp = {
    on: () => () => {},
    send: async (_method: string, params: { sessionId: string; prompt: Array<{ type: string; text: string }> }) => {
      await run({ sessionId: params.sessionId, cwd: root, codexArgs: [], userText: BOOKING_LINE, promptBlocks: params.prompt, audience: 'operator', isAborted: () => false,
        push: noop, pushWithMeta: noop, pushToolCall: noop, pushToolResult: async (call) => { if (call.name === 'app_build') toolResult = call.result; },
        pushSessionUpdate: noop, pushUsage: noop, requestApproval: async () => 'allow-once' } as AcpTurnContext);
      return { stopReason: 'end_turn' };
    },
  } as unknown as AcpConnection;
  await runChatTurnAcp(acp, BOOKING_LINE, { sessionId: session.id, provider: '', client: {} as never, setSessionId: () => {} });
  assert.ok(toolResult, 'the model did not call app_build');
  assert.deepEqual(listing(), before, 'app_build created an app folder');
  return JSON.stringify(toolResult);
}
