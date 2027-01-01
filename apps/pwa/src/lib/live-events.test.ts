import { expect, test } from 'bun:test';
import { reopenLiveEvents, subscribeLiveEvents } from './live-events';

/** A service whose lines the test holds in its hand. */
function service(answer?: () => Response | null) {
  const asked: string[] = [], lines: Array<{ say: (text: string) => void; end: () => void; open: boolean }> = [];
  const client = { fetchResponse: async (path: string, init?: RequestInit) => {
    asked.push(path);
    const other = answer?.(); if (other) return other;
    return new Response(new ReadableStream<Uint8Array>({ start(controller) {
      const line = { open: true, say: (text: string) => controller.enqueue(new TextEncoder().encode(text)), end: () => { line.open = false; controller.close(); } };
      init?.signal?.addEventListener('abort', () => { if (line.open) { line.open = false; controller.error(new Error('stopped')); } });
      lines.push(line);
    } }));
  } };
  return { asked, lines, client: client as never, open: () => lines.filter((line) => line.open).length };
}
const moment = (ms = 20) => new Promise((done) => setTimeout(done, ms));

test('three who want news share one line; one who comes later opens it anew with all topics, and only who heard it before asks again', async () => {
  const s = service(), got: string[] = [], back: string[] = [];
  const want = (name: string, topic: string) => subscribeLiveEvents(s.client, { topics: [topic], onEvent: (block) => got.push(`${name} ${block}`), onBack: () => back.push(name) });
  const leave = [want('list', 'session.'), want('account', 'config.changed')];
  await moment();
  expect([s.asked, s.open()]).toEqual([['/v1/events?topics=session.,config.changed'], 1]);
  leave.push(want('doing', 'agent.status'));
  await moment();
  expect([s.asked[1], s.open(), back]).toEqual(['/v1/events?topics=session.,config.changed,agent.status', 1, ['list', 'account']]);
  leave.push(want('again', 'session.')); // nothing new is wanted: the line stays
  s.lines[1]!.say(': ping\n\nevent: a\nda'); s.lines[1]!.say('ta: 1\n\n');
  await moment();
  expect([s.asked.length, got]).toEqual([2, ['list', 'account', 'doing', 'again'].map((name) => `${name} event: a\ndata: 1`)]);
  leave.slice(0, 3).forEach((go) => go());
  expect(s.open()).toBe(1);
  leave[3]!(); await moment();
  expect(s.open()).toBe(0);
});

test('a broken line is said once, comes back by itself, and who heard it asks again', async () => {
  let away = false;
  const s = service(() => (away ? new Response('no', { status: 503 }) : null)), said: string[] = [];
  const leave = subscribeLiveEvents(s.client, { topics: ['x'], onEvent: (block) => said.push(block), onBack: () => said.push('back'), onBroken: (why) => said.push(`broken ${why.status ?? 'cut'}`) });
  await moment();
  away = true; s.lines[0]!.end();
  await moment(1100); // the first pause, then the service is still away
  expect([s.asked.length, said]).toEqual([2, ['broken cut']]);
  away = false;
  await moment(2100);
  s.lines[1]!.say('event: x\ndata: 1\n\n'); await moment();
  expect(said).toEqual(['broken cut', 'back', 'event: x\ndata: 1']);
  leave();
}, 10_000);

test('a refusal is not asked again soon; a new key opens the line at once', async () => {
  let refuse = true;
  const s = service(() => (refuse ? new Response('who are you', { status: 401 }) : null)), said: unknown[] = [];
  const leave = subscribeLiveEvents(s.client, { topics: ['x'], onEvent: () => {}, onBroken: (why) => said.push(why) });
  await moment(1200);
  expect([s.asked.length, said]).toEqual([1, [{ status: 401, message: '401: who are you' }]]);
  refuse = false; reopenLiveEvents(s.client); await moment();
  expect([s.asked.length, s.open()]).toEqual([2, 1]);
  leave();
});

test('a tab nobody looks at lets its line go; seen again, it opens one and who heard it asks again', async () => {
  const had = Object.getOwnPropertyDescriptor(globalThis, 'document'), told = new Set<() => void>();
  const page = { visibilityState: 'visible', addEventListener: (_: string, fn: () => void) => told.add(fn), removeEventListener: (_: string, fn: () => void) => told.delete(fn) };
  Object.defineProperty(globalThis, 'document', { value: page, configurable: true });
  const look = (state: string) => { page.visibilityState = state; for (const fn of told) fn(); };
  try {
    const s = service(), back: string[] = [];
    const leave = [subscribeLiveEvents(s.client, { topics: ['x'], onEvent: () => {}, onBack: () => back.push('first') })];
    await moment();
    look('hidden'); await moment(200); look('visible'); await moment();
    expect([s.asked.length, s.open()]).toEqual([1, 1]); // a short look elsewhere
    look('hidden'); await moment(3200);
    expect(s.open()).toBe(0);
    leave.push(subscribeLiveEvents(s.client, { topics: ['y'], onEvent: () => {}, onBack: () => back.push('came while hidden') })); await moment();
    expect(s.asked.length).toBe(1);
    look('visible'); await moment();
    expect([s.asked[1], s.open(), back]).toEqual(['/v1/events?topics=x,y', 1, ['first', 'came while hidden']]);
    leave.forEach((go) => go());
    expect([s.open(), told.size]).toEqual([0, 0]);
  } finally { if (had) Object.defineProperty(globalThis, 'document', had); else delete (globalThis as { document?: unknown }).document; }
}, 10_000);
