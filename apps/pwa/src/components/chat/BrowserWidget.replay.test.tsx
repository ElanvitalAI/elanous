// VIEW-BROWSER-AGENT-TAB A4 r1 ③ — the real BrowserWidget mounted in a DOM: a replay frame carrying several actor events
// draws each one in its turn (consent wait · answer · handoff · continue …), observed at every React commit.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, createElement, Profiler } from 'react';
import { parseHTML } from 'linkedom';
import { BrowserWidget } from './BrowserWidget';
import { BROWSER_ACTOR_FEED_EVENT, type BrowserActorFeedFrame, type BrowserActorKind } from '@/lib/browser-actor-feed';
import type { BrowserWidgetData } from '@/lib/browser-activity';

const g = globalThis as Record<string, unknown>;
const keys = ['window', 'document', 'HTMLElement', 'Node', 'Event', 'CustomEvent', 'navigator', 'localStorage', 'IS_REACT_ACT_ENVIRONMENT'];
const originals = Object.fromEntries(keys.map((k) => [k, g[k]]));
const originalLog = console.log;
let root: import('react-dom/client').Root;
let host: HTMLElement;
const lines: string[] = [];

beforeEach(async () => {
  const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
  const store = new Map<string, string>();
  const localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } };
  Object.defineProperty(window, 'localStorage', { value: localStorage, configurable: true });
  const set = { window, document: window.document, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event,
    CustomEvent: window.CustomEvent, localStorage, navigator: { userAgent: 'Mozilla/5.0 Elanous Electron/39.0.0' }, IS_REACT_ACT_ENVIRONMENT: true };
  for (const [k, value] of Object.entries(set)) Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
  lines.length = 0;
  console.log = (line: unknown) => { lines.push(String(line)); };
  host = document.getElementById('root')!;
  const { createRoot } = await import('react-dom/client');
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  console.log = originalLog;
  for (const k of keys) Object.defineProperty(globalThis, k, { value: originals[k], configurable: true, writable: true });
});

const session = 'browser-replay-dom';
const data: BrowserWidgetData = {
  title: 'Shop', url: 'https://shop.example/', capture: null, crop: null, chips: [], sources: [], steps: [{ id: 'o', text: 'Open shop.example', status: 'done', session }],
  live: false, step: 'Open shop.example', handoff: null, elapsedMs: null, startedAt: null, session,
};
const ev = (seq: number, kind: BrowserActorKind) => ({ session, seq, at: seq, kind });

test('a replay frame draws every actor event in order, one commit each — the consent wait and the handoff are seen', async () => {
  const commits: string[] = [];
  const onRender = () => {
    const el = host.querySelector('[data-elanous-browser-actor]');
    if (el) commits.push(`${el.getAttribute('data-elanous-browser-actor-seq')}:${el.getAttribute('data-elanous-browser-actor')}:${el.textContent}`);
  };
  await act(async () => root.render(createElement(Profiler, { id: 'w', onRender }, createElement(BrowserWidget, { data, streaming: false }))));
  expect(lines).toEqual([`elanous-browser-widget {"kind":"watch","session":"${session}","after":0}`]);
  const frame: BrowserActorFeedFrame = { session, ended: false,
    events: [ev(1, 'step'), ev(2, 'waiting-for-consent'), ev(3, 'consent-resolved'), ev(4, 'handed-to-person'), ev(5, 'continued'), ev(6, 'stopped')] };
  commits.length = 0;
  await act(async () => { window.dispatchEvent(new window.CustomEvent(BROWSER_ACTOR_FEED_EVENT, { detail: frame })); });
  expect([...new Set(commits)]).toEqual([
    '1:step:', '2:waiting-for-consent:Waiting for your OK', '3:consent-resolved:', '4:handed-to-person:Your turn in the browser',
    '5:continued:', '6:stopped:Stopped',
  ]);
  // The same frame again draws nothing new (seen seqs, and the session has ended).
  commits.length = 0;
  await act(async () => { window.dispatchEvent(new window.CustomEvent(BROWSER_ACTOR_FEED_EVENT, { detail: frame })); });
  expect(commits).toEqual([]);
  expect(localStorage.getItem(`elanous.browser-actor.lastSeq.${session}`)).toBe('6');
});

test('a running first step that waits on consent: the widget adopts only its own call\'s announced session and shows the wait', async () => {
  const running: BrowserWidgetData = { ...data, session: null, live: true, step: 'Sign in with a saved sign-in',
    steps: [{ id: 'call-fill', text: 'Sign in with a saved sign-in', status: 'running' }] };
  await act(async () => root.render(createElement(BrowserWidget, { data: running, streaming: true })));
  const ask = 'elanous-browser-widget {"kind":"watch","call":"call-fill"}';
  expect(lines).toEqual([ask]);
  // «Not yet» (the desktop does not know the call) and another call's session (another turn · agent) are never adopted.
  await act(async () => { window.dispatchEvent(new window.CustomEvent(BROWSER_ACTOR_FEED_EVENT, { detail: { session: '', events: [], ended: false, call: 'call-fill' } })); });
  await act(async () => { window.dispatchEvent(new window.CustomEvent(BROWSER_ACTOR_FEED_EVENT, { detail: { session: 'browser-other', events: [], ended: false, call: 'call-other' } })); });
  expect(lines).toEqual([ask]);
  await act(async () => { window.dispatchEvent(new window.CustomEvent(BROWSER_ACTOR_FEED_EVENT, { detail: { session, events: [], ended: false, call: 'call-fill' } })); });
  expect(lines).toEqual([ask, `elanous-browser-widget {"kind":"watch","session":"${session}","after":0}`]);
  await act(async () => { window.dispatchEvent(new window.CustomEvent(BROWSER_ACTOR_FEED_EVENT, { detail: { session, events: [ev(1, 'step'), ev(2, 'waiting-for-consent')], ended: false } })); });
  expect(host.querySelector('[data-elanous-browser-actor]')?.textContent).toBe('Waiting for your OK');
  await act(async () => { window.dispatchEvent(new window.CustomEvent(BROWSER_ACTOR_FEED_EVENT, { detail: { session, events: [ev(3, 'consent-resolved')], ended: false } })); });
  expect(host.querySelector('[data-elanous-browser-actor]')?.getAttribute('data-elanous-browser-actor')).toBe('consent-resolved');
});

test('«not yet» is not a dead end: the step\'s result naming the session makes the widget follow it', async () => {
  const running: BrowserWidgetData = { ...data, session: null, live: true, step: 'Open shop.example',
    steps: [{ id: 'call-open', text: 'Open shop.example', status: 'running' }] };
  await act(async () => root.render(createElement(BrowserWidget, { data: running, streaming: true })));
  await act(async () => { window.dispatchEvent(new window.CustomEvent(BROWSER_ACTOR_FEED_EVENT, { detail: { session: '', events: [], ended: false, call: 'call-open' } })); });
  expect(lines).toEqual(['elanous-browser-widget {"kind":"watch","call":"call-open"}']);
  // The result arrives: the step now names its session — the widget watches it (no new ask by call).
  const done: BrowserWidgetData = { ...running, live: false, steps: [{ id: 'call-open', text: 'Open shop.example', status: 'done', session }] };
  await act(async () => root.render(createElement(BrowserWidget, { data: done, streaming: true })));
  expect(lines).toEqual(['elanous-browser-widget {"kind":"watch","call":"call-open"}', `elanous-browser-widget {"kind":"watch","session":"${session}","after":0}`]);
});

test('a completed recipe shows its measured revision and model-call badge', async () => {
  await act(async () => root.render(createElement(BrowserWidget, { data: { ...data, chips: ['r2 · LLM 0'] }, streaming: false })));
  expect(host.querySelector('[data-elanous-recipe-badge]')?.textContent).toBe('r2 · LLM 0');
});

test('a minutes-long wait is one Korean line with reason, minutes, percentage, deadline and Stop; two Esc presses stop it', async () => {
  Object.defineProperty(navigator, 'language', { value: 'ko-KR', configurable: true });
  const running: BrowserWidgetData = { ...data, live: true, step: 'Wait for the model',
    steps: [{ id: 'wait-call', text: 'Wait for the model', status: 'running', session, waiting: true }] };
  let stopped = 0;
  const onStop = () => { stopped++; };
  window.addEventListener('elanous:chat-stop', onStop);
  try {
    await act(async () => root.render(createElement(BrowserWidget, { data: running, streaming: true })));
    const frame: BrowserActorFeedFrame = { session, ended: false, events: [{ ...ev(1, 'page-wait'), pageWait: {
      reason: 'the model to finish', startedAt: 0, elapsedMs: 240000, deadline: 900000, percent: 75,
    } }] };
    await act(async () => { window.dispatchEvent(new window.CustomEvent(BROWSER_ACTOR_FEED_EVENT, { detail: frame })); });
    expect(host.querySelector('[data-elanous-browser-widget]')?.getAttribute('data-elanous-browser-widget')).toBe('line');
    expect(host.textContent).toContain('기다리는 중, 4분');
    expect(host.textContent).toContain('the model to finish');
    expect(host.textContent).toContain('75%'); expect(host.textContent).toContain('까지');
    const stop = host.querySelector<HTMLButtonElement>('[data-elanous-action="browser-widget-stop"]')!;
    expect(stop.textContent).toBe('멈추기');
    await act(async () => { stop.click(); }); expect(stopped).toBe(1);
    const escape = () => window.dispatchEvent(Object.assign(new window.Event('keydown'), { key: 'Escape' }));
    await act(async () => { escape(); }); expect(stopped).toBe(1);
    await act(async () => { escape(); }); expect(stopped).toBe(2);
    await act(async () => { window.dispatchEvent(new window.CustomEvent(BROWSER_ACTOR_FEED_EVENT, { detail: { session, events: [], ended: true } })); });
    expect(host.textContent).toContain('이전 버튼을 다시 누르지 말고');
  } finally { window.removeEventListener('elanous:chat-stop', onStop); }
});

test('a new message aborts a visible wait with its own reason before it is queued', async () => {
  const { stopBrowserWaitForMessage } = await import('@/lib/browser-activity');
  const controller = new AbortController();
  expect(stopBrowserWaitForMessage(controller)).toBe(false);
  const running: BrowserWidgetData = { ...data, live: true, steps: [{ id: 'wait-new-message', text: 'Wait', status: 'running', session, waiting: true }] };
  await act(async () => root.render(createElement(BrowserWidget, { data: running, streaming: true })));
  await act(async () => { window.dispatchEvent(new window.CustomEvent(BROWSER_ACTOR_FEED_EVENT, { detail: { session, ended: false,
    events: [{ ...ev(1, 'page-wait'), pageWait: { reason: 'model', startedAt: 0, elapsedMs: 60000, deadline: 900000 } }] } })); });
  expect(stopBrowserWaitForMessage(controller)).toBe(true);
  expect(controller.signal.aborted).toBe(true);
  expect(controller.signal.reason.message).toBe('new-message');
});
