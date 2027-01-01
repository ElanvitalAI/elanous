// LIVE-EYES-TALK — the card as a person meets it: what is said before the press, the line that says it sees and hears, the money, the sentence that
// was heard, the stop, and what stands there when it ended. The talk itself is made up here (lib/live-eyes/talk.ts has its own scene).
import { afterEach, beforeAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { world } from '../../../../../src/ux-sim/sim-world/desktop/LIVE-EYES-TALK';
import { JSDOM } from 'jsdom';
import { type ReactElement } from 'react';
import { act, createElement, simCreateRoot } from '@/lib/live-eyes/sim-react';
import type { Root } from 'react-dom/client';
import type { Talk, TalkView } from '@/lib/live-eyes/talk';
// Loaded before the made-up page stands: the button library asks once, when it is loaded, whether there is a page, and every test file after this one in the same run lives with the answer.
import { DaemonContext } from '@/components/providers/DaemonProvider';
import * as look from './LiveTalk';
import { LiveTalkCard } from '../settings/LiveTalkCard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const KEYS = ['window', 'document', 'navigator', 'localStorage', 'HTMLElement', 'Element', 'Node', 'Event', 'KeyboardEvent', 'getComputedStyle'] as const;
const kept = Object.fromEntries(KEYS.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
let dom: JSDOM, root: Root | null = null;
function install(): void {
  dom = new JSDOM('<!doctype html><body><div id="r"></div></body>', { url: 'http://localhost/app/chat/', pretendToBeVisual: true });
  Object.defineProperty(dom.window.navigator, 'language', { value: 'ko-KR', configurable: true });
  Object.defineProperty(dom.window.navigator, 'languages', { value: ['ko-KR'], configurable: true });
  for (const key of KEYS) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? dom.window : key === 'getComputedStyle' ? dom.window.getComputedStyle.bind(dom.window) : (dom.window as unknown as Record<string, unknown>)[key] });
}
beforeAll(() => { install(); });
afterEach(async () => { await act(async () => root?.unmount()); for (const key of KEYS) { const was = kept[key]; if (was) Object.defineProperty(globalThis, key, was); else delete (globalThis as Record<string, unknown>)[key]; } });
const ABOUT = {
  can: true, today: 0.12, limit: 2, perMinute: 0.07, frameEveryMs: 1000, // source: 내부 문서 `SKYDIVE-RESPONSE` §0c
};
async function mount(child: ReactElement, about: unknown = ABOUT): Promise<void> {
  install(); root = await simCreateRoot(dom.window.document.getElementById('r')!);
  const daemon = { client: { fetchJson: async () => about }, config: { baseUrl: '', token: '', provider: '' }, sessionId: 'chat-open', setSessionId() {} };
  await act(async () => { root!.render(createElement(DaemonContext.Provider, { value: daemon as never }, child)); });
}
const el = <T extends HTMLElement = HTMLElement>(name: string): T | null => dom.window.document.querySelector<T>(`[data-el="${name}"]`);
const click = (name: string) => act(async () => { el(name)!.click(); });
const VIEW: TalkView = {
  transcript: [], phase: 'on', heard: '', said: '', job: null, result: null, results: [], blind: null, hand: null, handFacts: { latestStep: null, needsPerson: null },
  money: { usd: 0.21, today: 0.33, limit: 2, seconds: 184 }, // source: 내부 문서 `SKYDIVE-RESPONSE` §0c
};

test('before the press the card says what goes out and what it costs; without a key it says what is missing', async () => {
  let started = 0;
  await mount(createElement(look.LiveTalkOffer, { start: () => { started += 1; } }));
  const words = dom.window.document.body.textContent!;
  expect(words).toContain('$0.07'); expect(words).toContain('$2.00'); expect(words).toContain('OpenAI'); expect(words).toContain('비밀번호');
  expect(started).toBe(0); await click('live.start'); expect(started).toBe(1);
  await act(async () => root?.unmount());
  await mount(createElement(look.LiveTalkOffer, { start() {} }), { ...ABOUT, can: false });
  expect(el('live.start')).toBeNull(); expect(el('live.needs-key')!.textContent).toContain('OpenAI 키');
  await act(async () => root?.unmount());
  await mount(createElement(look.LiveTalkOffer, { start() {} }), { ...ABOUT, today: 2 });
  expect(el<HTMLButtonElement>('live.start')!.disabled).toBe(true);
});

test('a missing key is still explained when the daily limit is reached', async () => {
  await mount(createElement(look.LiveTalkOffer, { start() {} }), { ...ABOUT, can: false, today: 2 });
  expect(el('live.start')).toBeNull(); expect(el('live.needs-key')!.textContent).toContain('OpenAI 키');
});

test('live setup shows the price before saving a pasted usable key and reports save failure', async () => {
  install(); root = await simCreateRoot(dom.window.document.getElementById('r')!);
  const calls: Array<{ path: string; body: unknown }> = [];
  let fail = false;
  const client = { fetchJson: async (path: string, init?: RequestInit) => {
    if (!init) return ABOUT;
    calls.push({ path, body: JSON.parse(String(init.body)) });
    if (path === '/v1/config/secrets') { if (fail) throw new Error('vault down'); return { stored: true }; }
    return { result: 'available' };
  } };
  const daemon = { client, config: { baseUrl: '', token: '', provider: '' }, sessionId: null, setSessionId() {} };
  await act(async () => { root!.render(createElement(DaemonContext.Provider, { value: daemon as never }, createElement(LiveTalkCard))); });
  expect(dom.window.document.body.textContent).toContain('$0.07');
  expect(dom.window.document.body.textContent).toContain('$2.00');
  expect(calls).toEqual([]);
  const paste = async () => { await act(async () => {
    const event = new dom.window.Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', { value: { getData: () => ' made-up-key ' } });
    el('live.key')!.dispatchEvent(event);
  }); };
  await paste();
  expect(calls).toEqual([
    { path: '/v1/live-eyes', body: { do: 'check-key', key: ' made-up-key ' } },
    { path: '/v1/config/secrets', body: { id: 'OPENAI_API_KEY', value: 'made-up-key' } },
  ]);
  expect(el('live.key-result')!.textContent).toContain('저장했어요');
  fail = true;
  await paste();
  expect(el('live.key-result')!.textContent).toContain('저장하지 못했어요');
});

test('real card displays the sentence before the real controller starts exactly that job', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'heard-dom-'));
  const w = world(dir, { autoDisplay: false });
  try {
    await mount(createElement(look.LiveTalk, { chat: null, onPage: true, close() {}, begin: w.begin }));
    await act(async () => { await Bun.sleep(100); w.service({ type: 'session.started' });
      w.service({ type: 'session.input_transcript.delta', delta: '표를 보여 줘' });
      w.service({ type: 'session.delegation.created', delegation: { id: 'd1', target: 'client' } });
      await Bun.sleep(650);
    });
    expect(el('live.job')?.textContent).toContain('표를 보여 줘');
    expect(el('live.job-countdown')).not.toBeNull();
    expect(w.asked).toEqual([]);
    await act(async () => { await Bun.sleep(2200); });
    expect(w.asked.map((x) => x.sentence)).toEqual(['표를 보여 줘']);
  } finally { await act(async () => root?.unmount()); root = null; rmSync(dir, { recursive: true, force: true }); }
});

test('the real card keeps a confirmed agent answer but not a live model guess', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'facts-dom-'));
  const w = world(dir, { autoDisplay: false });
  try {
    await mount(createElement(look.LiveTalk, { chat: null, onPage: true, close() {}, begin: w.begin }));
    await act(async () => { await Bun.sleep(100); w.service({ type: 'session.started' });
      w.service({ type: 'session.input_transcript.delta', delta: 'Read the price' });
      w.service({ type: 'session.delegation.created', delegation: { id: 'price' } });
      await Bun.sleep(650);
    });
    await click('live.job-change'); await click('live.job-start');
    await act(async () => { w.finish('Price: 129 dollars'); await Bun.sleep(10); });
    expect(el('live.result')?.textContent).toBe('Price: 129 dollars');
    await act(async () => { w.service({ type: 'session.output_transcript.delta', delta: 'Perhaps 900 dollars' }); });
    expect(el('live.facts')).toBeNull();
    await click('live.confirm-result');
    expect(el('live.facts')?.textContent).toContain('Price: 129 dollars');
    expect(el('live.facts')?.textContent).not.toContain('900 dollars');
    const before = w.fromPage.length;
    await act(async () => { w.service({ type: 'session.input_transcript.delta', delta: 'What was the price?' }); });
    const notes = w.fromPage.slice(before).map((event) => String(event.content ?? '')).join('\n');
    expect(notes).toContain('Price: 129 dollars');
    expect(notes).not.toContain('900 dollars');
    await act(async () => { await Bun.sleep(1500); });
    const repeated = w.fromPage.length;
    await act(async () => { w.service({ type: 'session.input_transcript.delta', delta: 'What was the price?' }); });
    const repeatedNotes = w.fromPage.slice(repeated).map((event) => String(event.content ?? '')).join('\n');
    expect(repeatedNotes).toContain('Price: 129 dollars');
    expect(repeatedNotes).not.toContain('900 dollars');
  } finally { await act(async () => root?.unmount()); root = null; rmSync(dir, { recursive: true, force: true }); }
});

test('hold-to-talk closes the actual microphone track on release and focus loss', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hold-dom-'));
  const w = world(dir);
  try {
    await mount(createElement(look.LiveTalk, { chat: null, onPage: true, close() {}, begin: w.begin }));
    await act(async () => { await Bun.sleep(100); w.service({ type: 'session.started' }); });
    expect(w.microphoneEnabled()).toBe(true);
    await click('live.hold-mode');
    expect(w.microphoneEnabled()).toBe(false);
    const button = el('live.hold')!;
    await act(async () => { button.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: ' ', bubbles: true })); });
    expect(w.microphoneEnabled()).toBe(true);
    await act(async () => { button.dispatchEvent(new dom.window.KeyboardEvent('keyup', { key: ' ', bubbles: true })); });
    expect(w.microphoneEnabled()).toBe(false);
    await act(async () => { button.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: ' ', bubbles: true })); dom.window.dispatchEvent(new dom.window.Event('blur')); });
    expect(w.microphoneEnabled()).toBe(false);
    await act(async () => { button.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: ' ', repeat: true, bubbles: true })); });
    expect(w.microphoneEnabled()).toBe(false);
    await click('live.open-mic'); expect(w.microphoneEnabled()).toBe(true);
  } finally { await act(async () => root?.unmount()); root = null; rmSync(dir, { recursive: true, force: true }); }
});

test('typing while the countdown runs keeps the first typed character', async () => {
  let show: (view: TalkView) => void = () => {};
  let current: TalkView = { ...VIEW, job: { sentence: '표를 보여 줘', state: 'heard', startsAt: Date.now() + 2000 } };
  const begin = ((on: { changed(view: TalkView): void }) => {
    show = on.changed;
    return { view: () => current, stop() {}, end() {}, pauseSeeing() {}, setTalkMode() {}, holdToTalk() {}, jobShown() {},
      editJob() { current = { ...current, job: { sentence: '표를 보여 줘', state: 'editing' } }; show(current); }, startJob() {}, dropJob() {} } satisfies Talk;
  }) as never;
  await mount(createElement(look.LiveTalk, { chat: null, onPage: true, close() {}, begin }));
  await act(async () => show(current));
  await act(async () => { dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'x', bubbles: true })); });
  expect(el<HTMLTextAreaElement>('live.job-words')!.value).toBe('표를 보여 줘x');
});

test('typing in another input pauses the card without stealing focus or its text', async () => {
  let show: (view: TalkView) => void = () => {};
  let current: TalkView = { ...VIEW, job: { sentence: '표를 보여 줘', state: 'heard', startsAt: Date.now() + 2000 } };
  const begin = ((on: { changed(view: TalkView): void }) => {
    show = on.changed;
    return { view: () => current, stop() {}, end() {}, pauseSeeing() {}, setTalkMode() {}, holdToTalk() {}, jobShown() {},
      editJob() { current = { ...current, job: { sentence: '표를 보여 줘', state: 'editing' } }; show(current); }, startJob() {}, dropJob() {} } satisfies Talk;
  }) as never;
  await mount(createElement(look.LiveTalk, { chat: null, onPage: true, close() {}, begin }));
  await act(async () => show(current));
  const other = dom.window.document.createElement('input'); dom.window.document.body.append(other); other.focus();
  const key = new dom.window.KeyboardEvent('keydown', { key: 'x', bubbles: true, cancelable: true });
  await act(async () => { other.dispatchEvent(key); });
  expect(key.defaultPrevented).toBe(false);
  expect(dom.window.document.activeElement).toBe(other);
  expect(el<HTMLTextAreaElement>('live.job-words')!.value).toBe('표를 보여 줘');
});

test('Korean IME composition pauses a countdown without moving the input focus', async () => {
  let show: (view: TalkView) => void = () => {};
  let current: TalkView = { ...VIEW, job: { sentence: '표를 보여 줘', state: 'heard', startsAt: Date.now() + 2000 } };
  const begin = ((on: { changed(view: TalkView): void }) => {
    show = on.changed;
    return { view: () => current, stop() {}, end() {}, pauseSeeing() {}, setTalkMode() {}, holdToTalk() {}, jobShown() {},
      editJob() { current = { ...current, job: { sentence: '표를 보여 줘', state: 'editing' } }; show(current); }, startJob() {}, dropJob() {} } satisfies Talk;
  }) as never;
  await mount(createElement(look.LiveTalk, { chat: null, onPage: true, close() {}, begin }));
  await act(async () => show(current));
  const other = dom.window.document.createElement('input'); dom.window.document.body.append(other); other.focus();
  await act(async () => { other.dispatchEvent(new dom.window.CompositionEvent('compositionstart', { bubbles: true })); });
  expect(current.job?.state).toBe('editing');
  expect(dom.window.document.activeElement).toBe(other);
});

test('the card shows that it sees and hears, the money and the sentence it heard; stop and end are one press each', async () => {
  const done: string[] = []; let show: (view: TalkView) => void = () => {};
  const begin = ((on: { changed(view: TalkView): void }) => { show = on.changed; const note = (name: string) => () => { done.push(name); };
    return { view: () => VIEW, stop: note('stop'), end: note('end'), setTalkMode() {}, holdToTalk() {}, pauseSeeing: (hide: boolean) => { done.push(`hide ${hide}`); }, jobShown: () => {}, editJob: note('edit'), startJob: (words?: string) => { done.push(`start ${words ?? ''}`); }, dropJob: note('drop'), confirmResult: note('confirm') } satisfies Talk; }) as never;
  await mount(createElement(look.LiveTalk, { chat: null, onPage: true, close() {}, begin }));
  await act(async () => show(VIEW));
  expect(el('live.state')!.textContent).toBe('엘라누스가 보고 듣고 있어요');
  expect(el('live.last-none')!.textContent).toBe('보낸 화면이 없어요.');
  await act(async () => show({ ...VIEW, lastFrame: { src: 'data:image/png;base64,YmxhY2s=', at: Date.now() - 3000 } }));
  expect(el('live.last-frame')!.querySelector('img')!.getAttribute('src')).toBe('data:image/png;base64,YmxhY2s=');
  expect(el('live.last-frame')!.textContent).toContain('3초 전에 보냈어요');
  await act(async () => show({ ...VIEW, blind: 'private', lastFrame: null }));
  expect(el('live.last-frame')).toBeNull(); expect(el('live.last-none')).not.toBeNull();
  expect(el('live.money')!.textContent).toContain('$0.21'); expect(el('live.money')!.textContent).toContain('3:04'); expect(el('live.money')!.textContent).toContain('$2.00');
  await act(async () => show({ ...VIEW, facts: [{ task: 'Read the price', answer: 'Price: 129 dollars' }] }));
  expect(el('live.facts')!.textContent).toContain('Price: 129 dollars');
  await act(async () => show({ ...VIEW, result: 'Price: 129 dollars' }));
  expect(el('live.confirm-result')!.textContent).toBe('이 답을 기억하기'); await click('live.confirm-result');
  await act(async () => show({ ...VIEW, job: { sentence: '이 표 지워 줘', state: 'needs-press' } }));
  expect(el('live.job')!.textContent).toContain('이 표 지워 줘'); expect(el('live.job-change')).not.toBeNull(); await click('live.job-start');
  await act(async () => show({ ...VIEW, job: { sentence: '표로 만들어 줘', state: 'heard', startsAt: Date.now() + 2000 } }));
  const countdown = el<HTMLProgressElement>('live.job-countdown')!;
  expect(countdown.max).toBe(2000); expect(countdown.value).toBeGreaterThan(0);
  await click('live.job-change');
  await act(async () => show({ ...VIEW, job: { sentence: '표로 만들어 줘', state: 'editing' } }));
  expect(el<HTMLTextAreaElement>('live.job-words')!.value).toBe('표로 만들어 줘'); await click('live.job-start');
  await act(async () => show({ ...VIEW, results: [{ id: 1, sentence: 'Chart', answer: 'Chart ready' }, { id: 2, sentence: 'List', answer: 'List ready' }, { id: 3, sentence: 'Note', answer: 'Note ready' }] }));
  expect([...dom.window.document.querySelectorAll('[data-el="live.result"]')].map((node) => node.textContent)).toEqual(['ChartChart ready', 'ListList ready', 'NoteNote ready']);
  await act(async () => show({ ...VIEW, blind: 'private', hand: 'unsure' }));
  expect(el('live.state')!.textContent).toContain('화면은 보지 않아요'); expect(el('live.hand')!.textContent).toContain('트레이'); await click('live.hide');
  await click('live.stop'); await act(async () => { dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape' })); }); await click('live.end');
  expect(done).toEqual(['confirm', 'start ', 'edit', 'start 표로 만들어 줘', 'hide true', 'stop', 'stop', 'end']);
  await act(async () => show({ ...VIEW, phase: 'ended', why: 'day-limit' }));
  expect(el('live.state')!.textContent).toBe('하루 한도에 닿아서 끝냈어요.'); expect(el('live.stop')).toBeNull(); expect(el('live.again')).not.toBeNull();
  await act(async () => show({ ...VIEW, phase: 'ended', why: 'quiet' }));
  expect(el('live.state')!.textContent).toBe('한동안 말이 없어서 끝냈어요.');
  await click('live.again');
  expect(el('live.talk')!.dataset.phase).toBe('opening');
});

test('pressing the heard card holds the countdown without starting work', async () => {
  const done: string[] = []; let show: (view: TalkView) => void = () => {};
  const begin = ((on: { changed(view: TalkView): void }) => { show = on.changed; return {
    view: () => VIEW, stop() {}, end() {}, pauseSeeing() {}, editJob: () => { done.push('hold'); },
    startJob: () => { done.push('start'); }, dropJob() {},
  } satisfies Talk; }) as never;
  await mount(createElement(look.LiveTalk, { chat: null, onPage: true, close() {}, begin }));
  await act(async () => show({ ...VIEW, job: { sentence: 'Make a table', state: 'heard', startsAt: Date.now() + 2000 } }));
  expect(el('live.job')!.textContent).toContain('Make a table');
  expect(el<HTMLProgressElement>('live.job-countdown')!.max).toBe(2000);
  await act(async () => { el('live.job')!.dispatchEvent(new dom.window.Event('pointerdown', { bubbles: true })); });
  expect(done).toEqual(['hold']);
});
test('live hand facts and the current frame work together', async () => {
  const rootDir = mkdtempSync(join(tmpdir(), 'live-hand-frame-'));
  const rig = world(rootDir);
  const talk = await rig.press();
  const until = async (ready: () => boolean) => {
    const deadline = Date.now() + 5000;
    while (!ready()) { if (Date.now() >= deadline) throw new Error('timed out waiting for live talk'); await new Promise((resolve) => setTimeout(resolve, 10)); }
  };
  try {
    await until(() => talk.view().money !== null && rig.liveReady());
    rig.service({ type: 'session.started' });
    await until(() => rig.seeing() !== null);
    rig.emitFrame('data:image/png;base64,cGljdHVyZQ==');
    expect(talk.view().lastFrame?.src).toBe('data:image/png;base64,cGljdHVyZQ==');
    rig.live({ kind: 'workflow.run.node-done', detail: { runId: 'run-1', seq: 1, step: 'fill-cells', needsPerson: 'Press Continue' } });
    await until(() => talk.view().handFacts?.latestStep === 'fill-cells');
    expect(talk.view().handFacts).toEqual({ latestStep: 'fill-cells', needsPerson: 'Press Continue' });
    expect(talk.view().lastFrame?.src).toBe('data:image/png;base64,cGljdHVyZQ==');
    expect(rig.fromPage.filter((event) => event.content === 'The run is waiting for you: Press Continue.')).toHaveLength(1);
    expect(rig.handStops()).toBe(0);
    talk.pauseSeeing(true);
    expect(talk.view().lastFrame).toBeNull();
    expect(talk.view().handFacts.latestStep).toBe('fill-cells');
  } finally { talk.end(); rmSync(rootDir, { recursive: true, force: true }); }
}, 10_000);
