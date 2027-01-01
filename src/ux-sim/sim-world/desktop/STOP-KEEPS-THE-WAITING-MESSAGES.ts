// STOP-KEEPS-THE-WAITING-MESSAGES — Stop in the chat ends the running answer, and nothing that waited goes out by itself: not from the
// page, not from another window, a phone or a terminal, and not after the service began anew. What waited stays in sight with «Send»
// and «Remove». Real: the chat page (its queue, list and buttons), its line over a WebSocket, the chat service and the turn bridge.
// Synthetic: the browser around the page (jsdom, no pixels) and the model, which answers when the scene lets it.
import assert from 'node:assert/strict';
import { spyOn } from 'bun:test';
import { mkdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { bridgeCoreTurnToAcp } from '../../../acp/core-turn-bridge.js';
import { INPUT_SOURCE_META_KEY } from '../../../acp/input-source-meta.js';
import { runAcpServer } from '../../../acp/server.js';
import type { AcpConnectionHandler } from '../../../acp/transport/index.js';
import { handTurn } from '../../../browser-shared/hand-hold.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import * as llm from '../../../llm.js';
import { DaemonSessionHistory } from '../../../boot/daemon-runtime.js';
import { handlePromptStreamPost } from '../../../nexus/api/meta-api.js';
import { createSession, sessionRoot } from '../../../session/index.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from '../types.js';

/** What the web chat of a member has in its page: it has no line, and asks over `/v1/prompt/stream`. */
const BARE_WEBCHAT_META_NAME = 'elanous-bare-webchat';
const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const pass = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });
/** Time goes by, and the pages draw what has come. */
let wait = pass;
/** Long enough for a line that starts by itself: without the hold the next turn begins within a few milliseconds. */
const QUIET_MS = 150;
export const until = async (what: string, ok: () => boolean) => {
  for (const end = Date.now() + 8_000; !ok();) { if (Date.now() > end) throw new Error(`${what}: did not happen`); await wait(5); }
};

export const same = (seen: unknown, wanted: unknown, what: string) => assert.deepEqual(seen, wanted, `${what}, observed ${JSON.stringify(seen)}`);

type Turn = { text: string; begunAt: number; said: boolean };
const ran: Turn[] = [];
const done = new Set<string>();
export const words = () => ran.map((turn) => turn.text);

/** The chat service of this computer behind a loopback WebSocket, as the page reaches it. */
async function service(port = 0) {
  const stop = new AbortController();
  let accept!: (handler: AcpConnectionHandler) => void;
  const accepting = new Promise<AcpConnectionHandler>((resolve) => { accept = resolve; });
  const over = runAcpServer({
    shutdownSignal: stop.signal, toolApproval: 'off', hasSession: () => true, extMethodAllowlist: ['elanous/'],
    runTurn: bridgeCoreTurnToAcp({ getMessages: ({ userText }) => [{ role: 'user', content: userText }], getTools: () => [], dispatchTool: async () => ({}), pollMs: 5 } as Parameters<typeof bridgeCoreTurnToAcp>[0]),
    transportFactory: async (handler) => { accept(handler); return { kind: 'websocket', address: 'loopback', close: async () => {} }; },
  });
  const handler = await accepting;
  let cut = false;
  const lines = new Set<{ close(): void }>();
  let deaf = false;
  /** The road of a page without a line. `deaf`: the message comes in, and the connection is lost before a word goes back. */
  const stream = async (req: Request): Promise<Response> => {
    const answer = await handlePromptStreamPost(req, { noAuth: true, history: new DaemonSessionHistory(), toolCwd: sessionRoot(), toolSurface: { kind: 'chat', specs: [], dispatch: async () => ({ ok: true }) } } as never);
    if (!deaf) return answer;
    await answer.body?.cancel();
    return new Response(new ReadableStream({ start: (out) => { out.close(); } }), { headers: { 'content-type': 'text/event-stream' } });
  };
  const socket = Bun.serve<{ feed: WritableStreamDefaultWriter<Uint8Array> } | undefined>({
    port, hostname: '127.0.0.1', fetch: async (req, srv) => new URL(req.url).pathname === '/v1/prompt/stream' ? stream(req) : !cut && srv.upgrade(req, { data: undefined }) ? undefined : new Response('no', { status: 400 }),
    websocket: {
      open(ws) {
        lines.add(ws);
        const inbound = new TransformStream<Uint8Array, Uint8Array>();
        ws.data = { feed: inbound.writable.getWriter() };
        void handler({ readable: inbound.readable, writable: new WritableStream<Uint8Array>({ write: (chunk) => { ws.send(chunk); } }), peerId: crypto.randomUUID(),
          audience: 'operator', webClient: true, close: async () => ws.close() });
      },
      message(ws, frame) { void ws.data!.feed.write(typeof frame === 'string' ? new TextEncoder().encode(frame) : new Uint8Array(frame)); },
      close(ws) { lines.delete(ws); void ws.data?.feed.close().catch(() => undefined); },
    },
  });
  return { url: `http://127.0.0.1:${socket.port}`, port: socket.port,
    /** The line between the pages and the service is lost, and comes back. The service goes on. */
    line: (up: boolean) => { cut = !up; if (cut) for (const one of lines) one.close(); },
    deaf: (on: boolean) => { deaf = on; },
    end: async () => { await socket.stop(true); stop.abort(); await over; } };
}

interface Page { say(text: string): void; next(): string[]; held(): string[]; list(): string[]; press(label: string): void; stoppable(): boolean; talk(): { role: string; text: string; meta?: { stopReason?: string } }[] }
interface Other { read(): string; stop(): unknown; say(text: string, source?: string): Promise<{ stopReason: string }> }
interface Kit {
  page(sessionId: string): Promise<Page>; other(sessionId: string): Promise<Other>;
  starts(text: string): Promise<void>; ends(text: string): Promise<void>; still(what: string, act: () => void | Promise<void>): Promise<void>;
  /** Every window is closed, and the service begins anew. */
  restart(): Promise<void>;
  /** The service begins anew at the same address, and the windows stay open. */
  renew(): Promise<void>; daemon(): Awaited<ReturnType<typeof service>>;
  /** What the tab would still have when it is read again. */
  kept(): string;
}

/** The chat pages and their service, for this scene and A-HELD-MESSAGE-TWO-HOLES. */
export async function withStoppedChat(ctx: SimWorldScenarioContext, steps: (kit: Kit) => Promise<void>, bare = false): Promise<SimWorldScenarioOutcome> {
  const root = join(ctx.universeRoot, '.elanous'), priorDir = process.env.ELANOUS_STATE_DIR, priorConfig = getElanousConfigDirOverride();
  mkdirSync(root, { recursive: true });
  process.env.ELANOUS_STATE_DIR = root; setElanousConfigDir(root);
  ran.length = 0; done.clear();
  const model = spyOn(llm, 'streamLLMWithTools').mockImplementation(async (messages, _handlers, opts) => {
    const text = String(messages.filter((message) => message.role === 'user').at(-1)?.content);
    const turn = handTurn.getStore();
    ran.push({ text, begunAt: turn?.begunAt ?? 0, said: turn?.said === true });
    while (!done.has(text) && !opts?.signal?.aborted) await pass(5);
    return 'ok';
  });
  const g = globalThis as Record<string, unknown>, keys = ['window', 'document', 'localStorage', 'navigator', 'IS_REACT_ACT_ENVIRONMENT', 'HTMLElement', 'Element', 'Node'];
  const saved = keys.map((key) => [key, Object.getOwnPropertyDescriptor(g, key)] as const);
  const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost:4100/app/chat' });
  dom.window.localStorage.setItem('elanous.pwa.debug.forward', 'off');
  if (bare) dom.window.document.head.innerHTML = `<meta name="${BARE_WEBCHAT_META_NAME}" content="1">`;
  const win = Object.assign(new EventTarget(), { sessionStorage: dom.window.sessionStorage, localStorage: dom.window.localStorage, innerWidth: 1200,
    location: { search: '', href: 'http://localhost:4100/app/chat' }, history: { state: null, replaceState() {} },
    HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Node: dom.window.Node });
  for (const [key, value] of Object.entries({ window: win, document: dom.window.document, localStorage: dom.window.localStorage, navigator: { userAgent: 'fixture', language: 'en' },
    IS_REACT_ACT_ENVIRONMENT: true, HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Node: dom.window.Node })) Object.defineProperty(g, key, { configurable: true, writable: true, value });
  const open: { close(): void }[] = [], quiet = spyOn(console, 'error').mockImplementation(() => undefined);
  let daemon: Awaited<ReturnType<typeof service>> | undefined;
  try {
    const React = requirePwa('react'), { create, act } = requirePwa('react-test-renderer');
    wait = (ms) => act(() => pass(ms));
    const pwa = '../../../../apps/pwa/src/';
    const { ChatLayout } = await import(`${pwa}components/chat/ChatLayout.tsx`);
    const { ChatInput } = await import(`${pwa}components/chat/ChatInput.tsx`);
    const { ChatHistory } = await import(`${pwa}components/chat/ChatHistory.tsx`);
    const { ChatQueueChips } = await import(`${pwa}components/chat/ChatQueueChips.tsx`);
    const { DaemonContext } = await import(`${pwa}components/providers/DaemonProvider.tsx`);
    const { DaemonClient } = await import(`${pwa}lib/daemon-client.ts`);
    daemon = await service();

    const lineTo = (url: string) => new DaemonClient({ baseUrl: url, token: '', provider: 'anthropic' } as never);
    /** One window with the chat page. */
    const page = async (sessionId: string) => {
      const config = { baseUrl: daemon!.url, token: '', provider: 'anthropic' }, client = lineTo(config.baseUrl);
      // Everything but the chat line: an empty computer.
      Object.assign(client, { fetchJson: async () => ({ messages: [], items: [], projects: [], organs: [] }), fetchResponse: async () => Response.json({ items: [], decisions: [] }),
        subscribeChatEvents: () => () => {}, subscribeChatFeedbackEvents: () => () => {}, voiceWsUrl: () => '', voiceCost: async () => ({}) });
      let tree!: ReturnType<typeof create>;
      await act(async () => { tree = create(React.createElement(DaemonContext.Provider, { value: { client, config, sessionId, setSessionId() {}, setConfig() {}, daemonAvailable: true } }, React.createElement(ChatLayout))); });
      open.push({ close: () => act(() => { tree.unmount(); }) });
      await wait(50); // its line is open
      const chips = () => tree.root.findByType(ChatQueueChips).props as { queue: { text: string }[]; held?: { text: string }[] };
      const button = (label: string) => tree.root.findAll((node: { type: unknown; props: Record<string, unknown> }) => node.type === 'button' && (node.props['aria-label'] === label || node.props['data-elanous-action'] === label))[0];
      return {
        say: (text: string) => { void tree.root.findByType(ChatInput).props.onSubmit(text); },
        next: () => chips().queue.map((entry) => entry.text),
        held: () => (chips().held ?? []).map((entry) => entry.text),
        /** What stands in the open list, as the person reads it. */
        list: () => tree.root.findAll((node: { type: unknown; props: Record<string, unknown> }) => node.type === 'ol' && node.props['data-elanous-held'] !== undefined).flatMap((ol: { findAllByType(type: string): { findByType(type: string): { children: string[] } }[] }) => ol.findAllByType('li').map((li) => li.findByType('span').children.join(''))),
        press: (label: string) => { const found = button(label); assert(found, `the button «${label}» is there`); found.props.onClick(); },
        talk: () => (tree.root.findByType(ChatHistory).props.messages as { role: string; text: string; meta?: { stopReason?: string } }[]),
        stoppable: () => !!button('chat-stop'),
      };
    };
    /** A program that knows nothing of the list: the phone app, a terminal. `source`: the clock. */
    const other = async (sessionId: string) => {
      const line = lineTo(daemon!.url).connectAcp({ sessionId });
      open.push(line);
      await line.ready;
      let read = '';
      line.on('sessionUpdate', (frame: { params?: { update?: { sessionUpdate?: string; content?: { text?: string } } } }) => { if (frame.params?.update?.sessionUpdate === 'agent_message_chunk') read += frame.params.update.content?.text ?? ''; });
      return { read: () => read, stop: () => line.send('session/cancel', { sessionId }),
        say: (text: string, source?: string) => line.send('session/prompt', { sessionId, prompt: [{ type: 'text', text }], ...(source ? { _meta: { [INPUT_SOURCE_META_KEY]: { kind: source, jobId: 'fixture' } } } : {}) }) as Promise<{ stopReason: string }> };
    };
    const starts = (text: string) => until(`«${text}» starts`, () => words().includes(text));
    const ends = async (text: string) => { done.add(text); };
    /** Nothing begins by itself. */
    const still = async (what: string, act: () => void | Promise<void>) => {
      const before = words();
      await act(); await wait(QUIET_MS);
      same(words(), before, `${what}: nothing starts by itself`);
    };

    await steps({ page, other, starts, ends, still, restart: async () => { for (const one of open.splice(0)) one.close(); await daemon!.end(); daemon = await service(); },
      renew: async () => { const { port } = daemon!; await daemon!.end(); daemon = await service(port); }, daemon: () => daemon!, kept: () => Object.values({ ...dom.window.sessionStorage }).join('\n') });
    return { ok: true };
  } catch (error) { return simWorldFailure(error instanceof AggregateError ? error.errors.map(String).join(' · ') : error instanceof Error ? error.message : String(error)); }
  finally {
    wait = pass;
    for (const one of open) try { one.close(); } catch { /* already closed */ }
    await wait(20);
    await daemon?.end(); model.mockRestore(); quiet.mockRestore(); dom.window.close();
    for (const [key, desc] of saved) if (desc) Object.defineProperty(g, key, desc); else Reflect.deleteProperty(g, key);
    if (priorDir === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = priorDir;
    if (priorConfig === undefined) resetElanousConfigDir(); else setElanousConfigDir(priorConfig);
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'STOP-KEEPS-THE-WAITING-MESSAGES',
  title: 'After Stop the waiting messages stay in sight and go only one by one, when the person presses Send',
  run: (ctx) => withStoppedChat(ctx, async ({ page, other, starts, ends, still, restart, daemon }) => {
    const chat = createSession().id;
    const a = await page(chat);

    // 0. Without Stop the line works on as before.
    a.say('zero'); await starts('zero');
    a.say('zero next'); await until('it waits', () => a.next().length === 1);
    await ends('zero'); await starts('zero next');
    await ends('zero next'); await until('the chat is free', () => !a.stoppable());

    // 1. Three messages wait. Stop: the answer ends, none of them starts, all are in sight.
    a.say('first'); await starts('first');
    for (const text of ['one', 'two', 'three']) a.say(text);
    await until('three wait', () => a.next().length === 3);
    await still('after Stop', () => a.press('chat-stop'));
    assert.equal(a.stoppable(), false, 'the running answer has ended');
    same([a.next(), a.held(), a.list()], [[], ['one', 'two', 'three'], ['1. one', '2. two', '3. three']], 'they stay in the open list, in order');

    // 2. A new message goes at once and pulls none along.
    a.say('new words'); await starts('new words');
    await still('the end of the new answer', () => ends('new words'));
    same(a.held(), ['one', 'two', 'three'], 'they still wait');

    // 3. «Send» on the second sends only the second, and it counts as written now. «Remove» takes one away.
    const pressedAt = Date.now();
    a.press('Send 2'); await starts('two');
    assert(ran.at(-1)!.said && ran.at(-1)!.begunAt >= pressedAt, `a message sent now is a new word of the person, observed ${JSON.stringify(ran.at(-1))}`);
    same(ran.map((turn) => turn.text).filter((text) => text === 'one' || text === 'three'), [], 'only the second went');
    await until('two are left', () => a.held().length === 2);
    await still('the end of its answer', () => ends('two'));
    a.press('Remove unsent 1'); await until('one is left', () => a.held().length === 1);
    same(a.held(), ['three'], 'the first is gone');
    await until('its line in the talk', () => a.talk().filter((line) => line.role === 'user' && line.text === 'two').length === 1);

    // 4. Messages of other windows, of a phone and of the clock wait at the service. Stop in one window holds them all.
    const b = await page(chat), phone = await other(chat), clock = await other(chat);
    await until('the other window shows the list too', () => b.held().length === 1);
    a.say('long'); await starts('long');
    b.say('from window two'); await wait(20);
    const fromPhone = phone.say('from the phone'); await wait(20);
    const byClock = clock.say('by the clock', 'scheduled'); await wait(20);
    await still('Stop with three clients', () => a.press('chat-stop'));
    const all = ['three', 'from window two', 'from the phone'];
    for (const [name, window] of [['this window', a], ['the other window', b]] as const) same(window.held(), all, `${name} shows them all`);
    assert.equal((await fromPhone).stopReason, 'cancelled');
    assert(/Not sent yet\. .*Send it again/.test(phone.read()), `the phone reads what happened, observed ${phone.read()}`);
    assert.equal((await byClock).stopReason, 'cancelled', 'the turn of the clock is over; its next time comes as usual');
    assert(!b.talk().some((line) => line.text === 'from window two'), 'the talk does not show it as sent');

    // 5. Stop in the window that has a waiting message itself stops the running answer.
    a.say('read elsewhere'); await starts('read elsewhere');
    b.say('mine'); await until('it can be stopped', () => b.stoppable()); await wait(20);
    await still('Stop in the window that waits', () => b.press('chat-stop'));
    await until('the answer in the first window has ended', () => !a.stoppable());
    assert.equal(a.talk().at(-1)?.meta?.stopReason, 'cancelled');
    same([a.held(), b.held()], [[...all, 'mine'], [...all, 'mine']], 'both show it');

    // 6. An Automation at its time limit ends its own turn only: the line goes on.
    a.say('goes on'); await starts('goes on');
    const late = clock.say('late clock', 'scheduled'); await wait(20);
    await clock.stop();
    assert.equal((await late).stopReason, 'cancelled');
    assert.equal(a.stoppable(), true, 'the answer of the person goes on');
    a.say('comes next'); await until('it waits', () => a.next().length === 1);
    await ends('goes on'); await starts('comes next'); await ends('comes next');
    await until('the chat is free', () => !a.stoppable());

    // 7. The service begins anew and the page is read again: still held, still in sight, nothing starts.
    let c!: Awaited<ReturnType<typeof page>>;
    await still('after a restart', async () => {
      await restart();
      c = await page(chat);
      await until('the list is back', () => c.held().length === 4);
    });
    same(c.held(), [...all, 'mine'], 'the same after a restart');
    c.press('Send 3'); await starts('from the phone');
    await still('the end of the message of the phone', () => ends('from the phone'));
    same(c.held(), ['three', 'from window two', 'mine'], 'only that one went');
    // The phone sends its words again, as it was told: they go, and do not wait twice.
    const phoneAgain = await other(chat);
    c.say('hold the line'); await starts('hold the line');
    const waits = phoneAgain.say('phone words'); await wait(20);
    await still('Stop again', () => c.press('chat-stop'));
    await waits; assert.equal(c.held().length, 4);
    void phoneAgain.say('phone words'); await starts('phone words');
    await until('it left the list', () => c.held().length === 3);
    await ends('phone words');

    // 8. The service cannot write its list (its disk is full or closed). The messages stay on the page, those that waited at the service
    // too, and are still there when the service begins anew and the page is read again.
    const other8 = createSession().id, blocked = join(sessionRoot(), `${Buffer.from(other8).toString('base64url')}.held-messages.json`);
    mkdirSync(join(blocked, 'full'), { recursive: true });
    const talker = await other(other8);
    void talker.say('eight'); await starts('eight');
    let d = await page(other8);
    d.say('at the service'); await wait(30); d.say('on the page');
    await until('one waits on the page', () => d.next().length === 1);
    await still('Stop without a list', () => d.press('chat-stop'));
    const own = ['at the service', 'on the page'];
    same(d.held(), own, 'the page holds them itself');
    assert(!d.talk().some((line) => line.role === 'user' && line.text === 'at the service'), 'the talk does not show it as sent');
    await still('after a restart without a list', async () => {
      await restart();
      d = await page(other8);
    });
    same(d.held(), own, 'nothing is lost by a list that was not written');

    // 9. «Send» while the line to the service is gone: it stands in its old place again, and goes when the line is back.
    daemon().line(false); await wait(20);
    await still('Send without a line', () => d.press('Send 1'));
    await until('it stands again', () => d.held().length === 2);
    same(d.held(), own, 'the same place, the same words');
    assert(!d.talk().some((line) => line.role === 'user' && line.text === 'at the service'), 'the talk does not show it as sent');
    daemon().line(true);

    // 10. It did go out, and the line is lost before the answer: it is not sent twice.
    await until('the line is back', () => { if (!words().includes('at the service') && !d.stoppable()) d.press('Send 1'); return words().includes('at the service'); });
    daemon().line(false); await wait(50);
    rmSync(blocked, { recursive: true }); // the service can write again
    daemon().line(true);
    await ends('at the service');
    await until('only the other one is left', () => !d.stoppable() && d.held().length === 1);
    same(d.held(), ['on the page'], 'only the other one is left');

    assert.equal(new Set(words()).size, ran.length, `every message went once, observed ${words().join(' · ')}`);
    ctx.recorder.event('stop.keeps', { turns: ran.length, held: d.held().length });
  }),
}];
