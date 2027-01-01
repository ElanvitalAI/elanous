// WORK-PART-SCREEN — runs the real screen script (standInSite + partScreen) in a small fake DOM against the real handleWorks.
import { createRequire } from 'node:module';
import { DaemonClient } from '../../../../apps/pwa/src/lib/daemon-client.js';
import { JSDOM } from 'jsdom';
import { withPartScreen } from '../../../../apps/pwa/src/lib/work-part-screen.js';
import { handleWorks } from '../../../nexus/api/works-route.js';
import type { BookingPart } from '../../../works/parts.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

async function rejectMessageFromAnotherWindow(id: string, part: BookingPart, root: string): Promise<{ entries: number; frame: boolean }> {
  const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
  const React = requirePwa('react') as typeof import('../../../../apps/pwa/node_modules/@types/react');
  const { act } = requirePwa('react-test-renderer') as { act: (fn: () => unknown) => Promise<void> };
  const { createRoot } = requirePwa('react-dom/client') as typeof import('../../../../apps/pwa/node_modules/@types/react-dom/client');
  const { WorkPageCard } = await import('../../../../apps/pwa/src/components/chat/blocks/WorkPageCard.js');
  const { DaemonContext } = await import('../../../../apps/pwa/src/components/providers/DaemonProvider.js');
  const dom = new JSDOM('<html><body><div id="root"></div></body></html>', { url: 'http://app/chat' });
  const keys = ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'MessageEvent', 'IS_REACT_ACT_ENVIRONMENT'] as const;
  const saved = new Map(keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of keys.slice(0, 7)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: dom.window[key as keyof typeof dom.window] });
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, writable: true, value: true });
  const request = async (path: string, init?: RequestInit): Promise<any> => {
    const res = await handleWorks(new Request(`http://app${path.startsWith('/v1/works') ? path : `/v1/works${path}`}`, init), { authorize: () => true, root });
    const text = await res.text();
    return { status: res.status, text, body: res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : null };
  };
  const client = new DaemonClient({ baseUrl: '', token: '', provider: '' });
  Object.assign(client, {
    fetchJson: client.fetchJson = async <T,>(path: string, init?: RequestInit): Promise<T> => {
      const res = await request(path, init);
      if (res.status >= 400) throw new Error(String(res.status));
      return res.body as T;
    },
    fetchResponse: client.fetchResponse = async (path: string, init?: RequestInit): Promise<Response> => {
      const res = await request(path, init);
      return new Response(res.text, { status: res.status, headers: res.body ? { 'content-type': 'application/json' } : {} });
    },
  });
  let app: ReturnType<typeof createRoot> | undefined;
  try {
    app = createRoot(dom.window.document.getElementById('root')!);
    await act(async () => {
      app!.render(React.createElement(DaemonContext.Provider, { value: { client, config: { baseUrl: '', token: '', provider: '' }, sessionId: 'owner', setSessionId: () => {}, setConfig: () => {} } }, React.createElement(WorkPageCard, { id })));
        await new Promise((resolve) => setTimeout(resolve, 100));
    });
    const card = dom.window.document.querySelector(`[data-elanous-work-card="${id}"]`);
    const frame = card?.querySelector('iframe');
    if (!card || !frame) return { entries: -1, frame: false };
    // Deliberately use the parent window, not the iframe's contentWindow. isCardFrame must reject it.
    const outsideSource = new MessageChannel().port1;
    dom.window.dispatchEvent(new dom.window.MessageEvent('message', { source: outsideSource, data: { type: 'elanous-part', n: 1, call: 'send', part: part.id, id: 'outside-window', content: { service: part.services[0]!.id, fields: { name: '창밖' } }, slots: ['2027-01-01T14:00:00.000Z'] } }));
    outsideSource.close();
    const message = new dom.window.MessageEvent('message', { data: { type: 'elanous-part', n: 1, call: 'send', part: part.id, id: 'outside-window', content: { service: part.services[0]!.id, fields: { name: '창밖' } }, slots: ['2027-01-01T14:00:00.000Z'] } });
    Object.defineProperty(message, 'source', { value: dom.window });
    dom.window.dispatchEvent(message);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const entries = (await request(`/${id}/entries`)).body?.entries as unknown[];
    return { entries: entries?.length ?? -1, frame: true };
  } finally {
    if (app) await act(async () => { app!.unmount(); await new Promise((resolve) => setTimeout(resolve, 20)); });
    for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
  }
}

const PAGE = '<!doctype html><html lang="ko"><head><title>해온 헤어</title></head><body><main><h1>해온 헤어</h1></main><footer>끝</footer></body></html>';
const EVERY = Object.fromEntries(['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].map((d) => [d, [['10:00', '20:00']]]));
const WANTED = {
  kind: 'booking',
  title: '예약',
  timezone: 'Asia/Seoul',
  slotMinutes: 30,
  resources: ['r1'],
  hours: EVERY,
  closedDates: [],
  daysAhead: 14,
  minMinutesAhead: 0, // 출처: #56621 · sample values
  maxSlots: 6, // 출처: #56621 · sample values
  maxOpenPerVisitor: 3, // 출처: #56621 · sample values
  services: [{ id: 'perm', name: '펌', minutes: 120 }], // 출처: #56621 · sample values
  fields: [{ id: 'name', label: '이름', type: 'text', required: true, max: 40 }], // 출처: #56621 · sample values
};

type Listener = (ev: any) => void;
class FakeEl {
  tagName: string;
  className = '';
  id = '';
  type = '';
  value = '';
  maxLength = 0; // 출처: #56621 · sample values
  required = false;
  disabled = false;
  attrs: Record<string, string> = {};
  children: FakeEl[] = [];
  listeners: Record<string, Listener[]> = {};
  private _text = '';
  constructor(tag: string) { this.tagName = tag.toUpperCase(); }
  get firstChild(): FakeEl | null { return this.children[0] ?? null; }
  get textContent(): string { return this.children.length ? this.children.map((c) => c.textContent).join('') : this._text; }
  set textContent(v: string) { this._text = String(v); this.children = []; }
  appendChild(c: FakeEl): FakeEl { this.children.push(c); return c; }
  removeChild(c: FakeEl): FakeEl { this.children = this.children.filter((x) => x !== c); return c; }
  setAttribute(k: string, v: string): void { this.attrs[k] = String(v); }
  getAttribute(k: string): string | null { return Object.hasOwn(this.attrs, k) ? this.attrs[k]! : null; }
  addEventListener(t: string, fn: Listener): void { (this.listeners[t] ??= []).push(fn); }
  click(): void { for (const fn of this.listeners['click'] ?? []) fn({ target: this }); }
  input(val: string): void { this.value = val; for (const fn of this.listeners['input'] ?? []) fn({ target: this }); }
  findAll(pred: (n: FakeEl) => boolean): FakeEl[] {
    const out: FakeEl[] = [];
    if (pred(this)) out.push(this);
    for (const c of this.children) out.push(...c.findAll(pred));
    return out;
  }
}

function mountVisitor(injectedHtml: string, partId: string, onMessage: (msg: any, reply: (answer: unknown) => void) => void) {
  const scripts = Array.from(injectedHtml.matchAll(/<script>([\s\S]*?)<\/script>/gi)).map((m) => m[1]!);
  const section = new FakeEl('section');
  section.setAttribute('data-part', partId);
  const winListeners: Record<string, Listener[]> = {};
  const doc = {
    readyState: 'complete',
    documentElement: { lang: 'ko' },
    createElement: (tag: string) => new FakeEl(tag),
    querySelector: (sel: string) => (sel === `section[data-part="${partId}"]` ? section : null),
    addEventListener: () => {},
  };
  const win: any = {
    document: doc,
    addEventListener: (t: string, fn: Listener) => { (winListeners[t] ??= []).push(fn); },
    parent: {
      postMessage: (msg: any) => {
        onMessage(msg, (answer) => {
          for (const fn of winListeners['message'] ?? []) fn({ source: win.parent, data: { type: 'elanous-part-answer', n: msg.n, answer } });
        });
      },
    },
  };
  for (const code of scripts) {
    new Function('window', 'document', code)(win, doc);
  }
  return { section };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WORK-PART-SCREEN',
  title: 'The real screen script books a time, rejects a second visitor for that time, and shows one row in the owner list',
  async run(ctx) {
    const call = async (method: string, path: string, body?: unknown, owner = true) => {
      const res = await handleWorks(new Request(`http://app/v1/works${path}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) }), { authorize: () => owner, root: ctx.universeRoot });
      const text = await res.text();
      return { status: res.status, text, body: res.headers.get('content-type')?.includes('json') ? JSON.parse(text) as Record<string, any> : null };
    };

    const id = (await call('POST', '', { html: PAGE })).body!.id as string;
    // E1: the model may hand the shipped part door a forbidden field. The 422 is the observed
    // answer; no folder/page mutation is allowed to sneak through before the real screen opens.
    const beforeWrong = (await call('GET', `/${id}/page`)).text;
    const wrong = await call('PUT', `/${id}/part`, { ...WANTED, fields: [{ id: 'card', label: '카드 번호', type: 'text', required: true, max: 40 }] });
    const afterWrong = (await call('GET', `/${id}/page`)).text;
    const untouched = (await call('GET', `/${id}`)).body!.parts as unknown[];
    ctx.recorder.event('work.part.invalid-model', { status: wrong.status, pageUnchanged: beforeWrong === afterWrong, parts: untouched.length });
    if (wrong.status !== 422 || beforeWrong !== afterWrong || untouched.length !== 0) return simWorldFailure('invalid model values changed the page', `expected 422, unchanged page, 0 parts; observed status ${wrong.status}, pageUnchanged ${beforeWrong === afterWrong}, parts ${untouched.length}`);
    const part = (await call('PUT', `/${id}/part`, WANTED)).body!.parts[0] as BookingPart;
    const outside = await rejectMessageFromAnotherWindow(id, part, ctx.universeRoot);
    ctx.recorder.event('work.part.outside-window', outside);
    if (outside.entries !== 0 || !outside.frame) return simWorldFailure('a message from another window changed the owner list', `expected iframe and 0 entries; observed iframe ${outside.frame}, entries ${outside.entries}`);
    const rawHtml = (await call('GET', `/${id}/page`)).text;
    const injected = withPartScreen(rawHtml, [part], { standIn: true });

    const bridge = (msg: any, reply: (answer: unknown) => void) => {
      if (!msg || msg.type !== 'elanous-part') return;
      if (msg.call === 'taken') {
        void call('GET', `/${id}/parts/${part.id}/taken`).then((r) => reply(r.body?.slots ?? []));
      } else if (msg.call === 'send') {
        void call('POST', `/${id}/parts/${part.id}/send`, { id: msg.id, content: msg.content, slots: msg.slots }).then((r) => reply(r.body?.answer ?? 'later'));
      }
    };

    // Both visitors open the page before the slot is taken
    const v1 = mountVisitor(injected, part.id, bridge);
    const v2 = mountVisitor(injected, part.id, bridge);
    await new Promise((r) => setTimeout(r, 20));

    const v1Day = v1.section.findAll((n) => n.getAttribute('data-date') !== null)[1]!;
    const pickedDate = v1Day.getAttribute('data-date')!;
    v1Day.click();
    const v1Time = v1.section.findAll((n) => n.getAttribute('data-time') === '14:00')[0]!;
    v1Time.click();
    v1.section.findAll((n) => n.tagName === 'INPUT')[0]!.input('가나다');
    v1.section.findAll((n) => n.className === 'wps-submit')[0]!.click();
    await new Promise((r) => setTimeout(r, 20));

    const v1Status = v1.section.findAll((n) => n.getAttribute('role') === 'status')[0]!.textContent;

    // Visitor 2 picks the same date and time
    const v2Day = v2.section.findAll((n) => n.getAttribute('data-date') === pickedDate)[0]!;
    v2Day.click();
    const v2Time = v2.section.findAll((n) => n.getAttribute('data-time') === '14:00')[0]!;
    v2Time.click();
    v2.section.findAll((n) => n.tagName === 'INPUT')[0]!.input('라마바');
    v2.section.findAll((n) => n.className === 'wps-submit')[0]!.click();
    await new Promise((r) => setTimeout(r, 20));

    const v2Status = v2.section.findAll((n) => n.getAttribute('role') === 'status')[0]!.textContent;
    const list = (await call('GET', `/${id}/entries`)).body!.entries as unknown[];

    ctx.recorder.event('work.part.screen', { v1Status, v2Status, entries: list.length });

    if (v1Status !== '예약이 완료되었습니다') return simWorldFailure('first visitor did not get confirmed', v1Status);
    if (!v2Status.includes('방금 다른 분이 먼저 예약했습니다')) return simWorldFailure('second visitor was not told taken', v2Status);
    if (list.length !== 1) return simWorldFailure('expected 1 entry in owner list', `entries: ${list.length}`);
    return { ok: true };
  },
}];
