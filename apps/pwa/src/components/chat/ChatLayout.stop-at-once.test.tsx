// «Stop» in a chat that answers over the request (no chat line), with a service that is slow or never answers: the screen stops, the stop is
// still sent when the service can take it, and the person is told when it could not be.
import { expect, spyOn, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { useState } from 'react';
import { toast } from 'sonner';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { DaemonClient } from '@/lib/daemon-client';
import { ChatHistory } from './ChatHistory';
import { ChatInput } from './ChatInput';
import { ChatLayout } from './ChatLayout';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
type Ask = { stop?: boolean; sessionId?: string; stopToken?: string; userText?: string };
const MAY_GO_ON = '여기서는 멈췄지만, 서비스에서는 답이 계속될 수 있습니다.';
const pass = (ms: number) => act(() => new Promise<void>((done) => { setTimeout(done, ms); })); // wait-reason: the page's own two seconds are measured

/** A chat page and a service that does what one case says: `announce` after so many ms (null: never), and its answer to the stop. */
async function desk(initial: string, service: { announce: number | null; stop?: () => Promise<Response> }, run: (d: {
  press(): void; writing(): boolean; say(text: string): void; stops: Ask[]; asks: Ask[]; told: string[]; breakLine(): void; bubbles(): { role: string; text: string; streaming?: boolean; meta?: { stopReason?: string } }[]; session(): string;
}) => Promise<void>): Promise<void> {
  const g = globalThis as Record<string, unknown>, keys = ['window', 'document', 'navigator', 'fetch'], saved = keys.map((key) => [key, Object.getOwnPropertyDescriptor(g, key)] as const);
  const values = new Map<string, string>(), storage = { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => { values.set(k, v); }, removeItem: (k: string) => { values.delete(k); } };
  const put = (key: string, value: unknown) => Object.defineProperty(g, key, { configurable: true, writable: true, value });
  put('window', Object.assign(new EventTarget(), { sessionStorage: storage, localStorage: storage, location: { search: '' } }));
  put('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
  put('navigator', { userAgent: 'fixture', language: 'ko-KR' });
  const stops: Ask[] = [], asks: Ask[] = [], told: string[] = [], breaks: (() => void)[] = [], quiet = [spyOn(toast, 'error').mockImplementation((text) => { told.push(String(text)); return 0; })];
  put('fetch', async (input: string, init?: RequestInit) => {
    if (!String(input).includes('/v1/prompt/stream')) return Response.json({ items: [], decisions: [], seats: [], messages: [] });
    const body = JSON.parse(String(init?.body)) as Ask;
    if (body.stop) { stops.push(body); return service.stop ? service.stop() : Response.json({ ok: true }); }
    asks.push(body);
    const line = (event: string, data: unknown) => new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    if (asks.length > 1) return new Response(new ReadableStream({ start(c) { c.enqueue(line('turn-begin', { sessionId: body.sessionId || 'next' })); c.enqueue(line('text-delta', { full: 'second answer', delta: 'second answer' })); c.enqueue(line('turn-end', { ok: true, sessionId: body.sessionId || 'next', text: 'second answer', stopReason: 'end_turn' })); c.close(); } }), { headers: { 'content-type': 'text/event-stream' } });
    return new Promise<Response>((answer, fail) => {
      init?.signal?.addEventListener('abort', () => fail(new DOMException('aborted', 'AbortError')), { once: true });
      breaks.push(() => fail(new TypeError('fetch failed')));
      if (service.announce === null) return;
      setTimeout(() => answer(new Response(new ReadableStream({ start(c) {
        c.enqueue(line('turn-begin', { sessionId: body.sessionId || 'made' })); c.enqueue(line('text-delta', { full: 'half', delta: 'half' }));
        init?.signal?.addEventListener('abort', () => { try { c.error(new DOMException('aborted', 'AbortError')); } catch { /* ended */ } }, { once: true });
      } }), { headers: { 'content-type': 'text/event-stream' } })), service.announce); // wait-reason: the case's slow service
    });
  });
  const config = { baseUrl: 'http://localhost', token: '', provider: 'anthropic' as const }, client = new DaemonClient(config);
  client.connectAcp = () => { throw new Error('no chat line'); };
  client.subscribeChatEvents = () => () => {}; client.subscribeChatFeedbackEvents = () => () => {};
  let tree!: ReactTestRenderer, session = initial;
  function Host() {
    const [sessionId, setSessionId] = useState(initial);
    session = sessionId;
    return <DaemonContext.Provider value={{ client, config, sessionId, setSessionId, setConfig: () => {} }}><ChatLayout /></DaemonContext.Provider>;
  }
  const button = () => tree.root.findAllByProps({ 'data-elanous-action': 'chat-stop' })[0];
  try {
    await act(async () => { tree = create(<Host />); });
    await act(async () => { void tree.root.findByType(ChatInput).props.onSubmit('first'); });
    await pass(50);
    await run({ press: () => { void act(() => { button()!.props.onClick(); }); }, writing: () => !!button(), say: (text) => { void act(() => { void tree.root.findByType(ChatInput).props.onSubmit(text); }); },
      stops, asks, told, breakLine: () => breaks[0]!(), bubbles: () => tree.root.findByType(ChatHistory).props.messages, session: () => session });
  } finally {
    await act(async () => { tree.unmount(); });
    for (const spy of quiet) spy.mockRestore();
    for (const [key, was] of saved) if (was) Object.defineProperty(g, key, was); else delete g[key];
  }
}
/** Milliseconds from now until the page no longer writes. */
async function ends(writing: () => boolean, most: number): Promise<number> {
  const from = performance.now();
  while (writing() && performance.now() - from < most) await pass(25);
  return performance.now() - from;
}

test('a service that never answers: the screen stops within about two seconds', async () => {
  await desk('held', { announce: null }, async ({ press, writing, bubbles, told, stops, breakLine }) => {
    expect(writing()).toBe(true);
    press();
    expect(await ends(writing, 4_000)).toBeLessThan(2_700);
    expect(bubbles().at(-1)).toMatchObject({ streaming: false, meta: { stopReason: 'aborted' } });
    expect([stops.length, told]).toEqual([0, []]);
    breakLine(); // the network gives up: nobody knows whether the service had taken the message
    await pass(20);
    expect(told).toEqual([MAY_GO_ON]);
  });
}, 15_000); // wait-reason: the page's own two seconds are measured

test('a second press stops the screen at once', async () => {
  await desk('held', { announce: null }, async ({ press, writing }) => {
    press(); press();
    expect(await ends(writing, 4_000)).toBeLessThan(500);
  });
}, 15_000); // wait-reason: a page is drawn

test('a slow service: the screen has stopped, and the stop is sent as soon as the service names the chat', async () => {
  await desk('held', { announce: 3_000 }, async ({ press, writing, stops, told, asks, bubbles }) => {
    press();
    expect(await ends(writing, 4_000)).toBeLessThan(2_700);
    await pass(1_300);
    expect(stops).toEqual([{ stop: true, sessionId: 'held', stopToken: asks[0]!.stopToken! }]);
    expect([told, bubbles().at(-1)!.text]).toEqual([[], '']); // what came after the stop is not written into the talk
  });
}, 15_000); // wait-reason: the page's own two seconds are measured

test('a service that answers: one stop is sent and the screen stops with it', async () => {
  await desk('held', { announce: 0 }, async ({ press, writing, stops, told, bubbles, say, asks }) => {
    press();
    expect(await ends(writing, 4_000)).toBeLessThan(500);
    expect([stops.length, told, bubbles().at(-1)!.text]).toEqual([1, [], 'half']);
    say('second'); await pass(50);
    expect([asks.at(-1)!.sessionId, bubbles().at(-1)!.text]).toEqual(['held', 'second answer']);
  });
}, 15_000); // wait-reason: a page is drawn

test('a new chat without a session: the stop reaches the chat the service made, and the next message goes there', async () => {
  await desk('', { announce: 3_000 }, async ({ press, writing, stops, asks, say, session }) => {
    press();
    expect(await ends(writing, 4_000)).toBeLessThan(2_700);
    await pass(1_300);
    expect([stops.map((s) => s.sessionId), session()]).toEqual([['made'], 'made']);
    say('second'); await pass(50);
    expect(asks.at(-1)!.sessionId).toBe('made');
  });
}, 15_000); // wait-reason: the page's own two seconds are measured

test('a new chat: a message sent before the service named the first one stays in its own chat', async () => {
  await desk('', { announce: 1_200 }, async ({ press, writing, stops, say, session }) => {
    press(); press();
    await ends(writing, 4_000);
    say('second'); await pass(100);
    expect(session()).toBe('next');
    await pass(1_400);
    expect([stops.map((s) => s.sessionId), session()]).toEqual([['made'], 'next']);
  });
}, 15_000); // wait-reason: the case's slow service

test('a stop that fails is told in the language of the person, and the screen stops all the same', async () => {
  await desk('held', { announce: 0, stop: () => Promise.reject(new TypeError('fetch failed')) }, async ({ press, writing, told }) => {
    press();
    expect(await ends(writing, 4_000)).toBeLessThan(500);
    expect(told).toEqual([MAY_GO_ON]);
  });
}, 15_000); // wait-reason: a page is drawn

test('an answer that had ended by itself is no failure', async () => {
  await desk('held', { announce: 0, stop: async () => Response.json({ ok: false, error: 'no-active-prompt' }, { status: 409 }) }, async ({ press, writing, told }) => {
    press();
    expect(await ends(writing, 4_000)).toBeLessThan(500);
    expect(told).toEqual([]);
  });
}, 15_000); // wait-reason: a page is drawn
