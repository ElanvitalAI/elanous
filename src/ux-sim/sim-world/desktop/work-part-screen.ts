// WORK-PART-SCREEN — runs the real screen script (standInSite + partScreen) in a small fake DOM against the real handleWorks.
import { withPartScreen } from '../../../../apps/pwa/src/lib/work-part-screen.js';
import { handleWorks } from '../../../nexus/api/works-route.js';
import type { BookingPart } from '../../../works/parts.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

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
    const part = (await call('PUT', `/${id}/part`, WANTED)).body!.parts[0] as BookingPart;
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
