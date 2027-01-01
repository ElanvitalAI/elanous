import { describe, expect, test } from 'bun:test';
import { dayIn, daySlots, slotsFor, type BookingPart, type RequestPart } from '../../../../src/works/parts';
import { partScreen, standInSite, withPartScreen } from './work-part-screen';

type FakeListener = (ev: any) => void;
class FakeNode {
  tagName: string;
  className = '';
  id = '';
  type = '';
  value = '';
  maxLength = 0; // 출처: #56621 · sample values
  required = false;
  disabled = false;
  attrs: Record<string, string> = {};
  children: FakeNode[] = [];
  listeners: Record<string, FakeListener[]> = {};
  private _text = '';
  constructor(tag: string) { this.tagName = tag.toUpperCase(); }
  get firstChild(): FakeNode | null { return this.children[0] ?? null; }
  get textContent(): string { return this.children.length ? this.children.map((c) => c.textContent).join('') : this._text; }
  set textContent(v: string) { this._text = String(v); this.children = []; }
  appendChild(c: FakeNode): FakeNode { this.children.push(c); return c; }
  removeChild(c: FakeNode): FakeNode { this.children = this.children.filter((x) => x !== c); return c; }
  setAttribute(k: string, v: string): void { this.attrs[k] = String(v); }
  getAttribute(k: string): string | null { return Object.hasOwn(this.attrs, k) ? this.attrs[k]! : null; }
  addEventListener(type: string, fn: FakeListener): void { (this.listeners[type] ??= []).push(fn); }
  click(): void { for (const fn of this.listeners['click'] ?? []) fn({ target: this }); }
  input(val: string): void { this.value = val; for (const fn of this.listeners['input'] ?? []) fn({ target: this }); }
  findAll(pred: (n: FakeNode) => boolean): FakeNode[] {
    const out: FakeNode[] = [];
    if (pred(this)) out.push(this);
    for (const c of this.children) out.push(...c.findAll(pred));
    return out;
  }
}

function runInFakeDom(scriptCode: string, opts: { lang?: string; sectionId: string; taken?: string[]; send?: (p: string, c: any, o: any) => Promise<any>; now?: number }) {
  const section = new FakeNode('section');
  section.setAttribute('data-part', opts.sectionId);
  const winListeners: Record<string, FakeListener[]> = {};
  const doc = {
    readyState: 'complete',
    documentElement: { lang: opts.lang ?? 'en' },
    createElement: (tag: string) => new FakeNode(tag),
    querySelector: (sel: string) => (sel === `section[data-part="${opts.sectionId}"]` ? section : null),
    addEventListener: () => {},
  };
  const win: any = {
    document: doc,
    elanousSite: {
      taken: async () => opts.taken ?? [],
      send: opts.send ?? (async () => 'done'),
    },
    addEventListener: (t: string, fn: FakeListener) => { (winListeners[t] ??= []).push(fn); },
    parent: { postMessage: () => {} },
    Date: opts.now !== undefined ? class extends Date { constructor(v?: any) { super(v ?? opts.now!); } static override now() { return opts.now!; } } : Date,
  };
  const fn = new Function('window', 'document', 'Date', scriptCode);
  fn(win, doc, win.Date);
  return { section, win, winListeners };
}

function extractScript(html: string): string {
  const m = /<script>([\s\S]*?)<\/script>/i.exec(html);
  if (!m) throw new Error('missing script');
  return m[1]!;
}

describe('work-part-screen', () => {
  test('never uses data-kit-part and escapes < in JSON', () => {
    const part: BookingPart = {
      kind: 'booking', id: 'p-xss', title: 'Book', timezone: 'Asia/Seoul',
      fields: [{ id: 'name', label: 'Name', type: 'text', required: true, max: 40 }], // 출처: #56621 · sample values
      maxOpenPerVisitor: 3, slotMinutes: 30, resources: ['r1'], // 출처: #56621 · sample values
      hours: { sun: [['10:00', '12:00']], mon: [['10:00', '12:00']], tue: [['10:00', '12:00']], wed: [['10:00', '12:00']], thu: [['10:00', '12:00']], fri: [['10:00', '12:00']], sat: [['10:00', '12:00']] },
      closedDates: [], daysAhead: 7, minMinutesAhead: 0, maxSlots: 4, // 출처: #56621 · sample values
      services: [{ id: 's1', name: '</script><img onerror>', minutes: 30 }], // 출처: #56621 · sample values
    };
    const out = withPartScreen('<html><body><section data-part="p-xss"></section></body></html>', [part], { standIn: true });
    expect(out).not.toContain('data-kit-part');
    expect(out).not.toContain('</script><img onerror>');
    expect(out).toContain('\\u003c/script>\\u003cimg onerror>');

    const { section } = runInFakeDom(extractScript(partScreen([part])), { sectionId: 'p-xss' });
    expect(section.findAll((n) => n.tagName === 'IMG')).toHaveLength(0);
    expect(section.textContent).toContain('</script><img onerror>');
  });

  test('computes identical open slots to src/works/parts.ts for lunch break, closed date, 120-min service, and America/New_York DST (2027-03-14)', async () => {
    const now = Date.parse('2027-03-12T15:00:00Z');
    const nyHours = {
      sun: [['01:00', '05:00'], ['10:00', '13:00'], ['14:00', '17:00']] as const,
      mon: [['10:00', '13:00'], ['14:00', '17:00']] as const,
      tue: [['10:00', '13:00'], ['14:00', '17:00']] as const,
      wed: [['10:00', '13:00'], ['14:00', '17:00']] as const,
      thu: [['10:00', '13:00'], ['14:00', '17:00']] as const,
      fri: [['10:00', '13:00'], ['14:00', '17:00']] as const,
      sat: [['01:00', '05:00'], ['10:00', '13:00'], ['14:00', '17:00']] as const,
    };
    const part: BookingPart = {
      kind: 'booking', id: 'p-dst', title: 'Salon', timezone: 'America/New_York',
      fields: [{ id: 'name', label: 'Name', type: 'text', required: true, max: 40 }], // 출처: #56621 · sample values
      maxOpenPerVisitor: 3, slotMinutes: 30, resources: ['r1', 'r2'], // 출처: #56621 · sample values
      hours: nyHours,
      closedDates: ['2027-03-15'],
      daysAhead: 4, minMinutesAhead: 0, maxSlots: 6, // 출처: #56621 · sample values
      services: [{ id: 'long', name: 'Color', minutes: 120 }], // 출처: #56621 · sample values
    };

    const taken = slotsFor(part, 'long', '2027-03-14', '10:00', 'r1')!; // r1 taken at 10:00, r2 still free!
    const bothTaken = [...taken, ...slotsFor(part, 'long', '2027-03-14', '14:00', 'r1')!, ...slotsFor(part, 'long', '2027-03-14', '14:00', 'r2')!];

    const { section } = runInFakeDom(extractScript(partScreen([part])), { sectionId: 'p-dst', taken: bothTaken, now });
    await Promise.resolve();
    await Promise.resolve();

    const dayBtns = section.findAll((n) => n.getAttribute('data-date') !== null);
    const renderedDays = dayBtns.map((b) => b.getAttribute('data-date')!);
    expect(renderedDays).not.toContain('2027-03-15'); // closed date excluded

    // Pick 2027-03-14 (DST spring-forward day in America/New_York)
    const dstBtn = dayBtns.find((b) => b.getAttribute('data-date') === '2027-03-14')!;
    dstBtn.click();
    const timeBtns = section.findAll((n) => n.getAttribute('data-time') !== null);
    const renderedTimes = timeBtns.map((b) => b.getAttribute('data-time')!);

    // Expected from parts.ts:
    const expectedTimes = daySlots(part, '2027-03-14').filter((t) => {
      return part.resources.some((r) => {
        const s = slotsFor(part, 'long', '2027-03-14', t, r);
        return s && Date.parse(s[0]!.split('/')[0]!) >= now && s.every((slot) => !bothTaken.includes(slot));
      });
    });

    expect(renderedTimes).toEqual(expectedTimes);
    // Lunch break check: 11:30 for 120m needs 11:30, 12:00, 12:30, 13:00 -> 13:00 is closed -> excluded!
    expect(renderedTimes).not.toContain('11:30');
    // 10:00 has r1 taken, r2 free -> included!
    expect(renderedTimes).toContain('10:00');
    // 14:00 has both r1 and r2 taken -> excluded!
    expect(renderedTimes).not.toContain('14:00');
    // Verify DST offset in slotsFor: 01:00 is -05:00, 03:00 is -04:00
    expect(slotsFor(part, 'long', '2027-03-14', '01:00', 'r1')![0]).toContain('-05:00');
    expect(slotsFor(part, 'long', '2027-03-14', '03:00', 'r1')![0]).toContain('-04:00');
  });

  test('standInSite creates new id per press, reuses on retry after later, and supports fallback without randomUUID', async () => {
    const posted: any[] = [];
    const winListeners: Record<string, FakeListener[]> = {};
    const win: any = {
      addEventListener: (t: string, fn: FakeListener) => { (winListeners[t] ??= []).push(fn); },
      parent: { postMessage: (msg: any) => { posted.push(msg); } },
    };
    const fn = new Function('window', 'crypto', extractScript(standInSite()));
    fn(win, {}); // no randomUUID -> fallback

    const p1 = win.elanousSite.send('p-1', { fields: { name: 'A' } }, { slots: ['s1'] });
    expect(posted).toHaveLength(1);
    const id1 = posted[0].id;
    expect(id1).toMatch(/^[\w-]{8,64}$/);
    for (const l of winListeners['message'] ?? []) l({ source: win.parent, data: { type: 'elanous-part-answer', n: posted[0].n, answer: 'later' } });
    expect(await p1).toBe('later');

    // Retry same press -> same id
    const p2 = win.elanousSite.send('p-1', { fields: { name: 'A' } }, { slots: ['s1'] });
    expect(posted[1].id).toBe(id1);
    for (const l of winListeners['message'] ?? []) l({ source: win.parent, data: { type: 'elanous-part-answer', n: posted[1].n, answer: 'done' } });
    expect(await p2).toBe('done');

    // New press -> new id
    const p3 = win.elanousSite.send('p-1', { fields: { name: 'A' } }, { slots: ['s1'] });
    expect(posted[2].id).not.toBe(id1);
    for (const l of winListeners['message'] ?? []) l({ source: win.parent, data: { type: 'elanous-part-answer', n: posted[2].n, answer: 'done' } });
    await p3;
  });

  test('the page in a tab of its own says that it is a preview, at once', async () => {
    const win: any = { addEventListener: () => {} };
    win.parent = win;
    win.postMessage = () => { throw new Error('nothing hears it'); };
    new Function('window', 'crypto', extractScript(standInSite()))(win, {});
    expect(await win.elanousSite.send('p-1', { fields: { name: 'A' } }, { slots: [] })).toBe('preview');
    expect(await win.elanousSite.taken('p-1')).toEqual([]);
    expect(partScreen([])).toContain('이 창은 미리 보기입니다.');
  });

  test('Korean language and request part closed state', () => {
    const req: RequestPart = {
      kind: 'request', id: 'p-req', title: '신청', timezone: 'Asia/Seoul',
      fields: [{ id: 'name', label: '이름', type: 'text', required: true, max: 40 }], // 출처: #56621 · sample values
      maxOpenPerVisitor: 1, opensAt: null, closesAt: '2020-01-01T00:00:00+09:00', capacity: null, // 출처: #56621 · sample values
    };
    const { section } = runInFakeDom(extractScript(partScreen([req])), { lang: 'ko', sectionId: 'p-req', now: Date.parse('2027-01-01T00:00:00Z') });
    expect(section.textContent).toContain('정원이 찼거나 접수가 마감되었습니다.');
  });

  test('closed booking page renders plain sentence in guest language without form', () => {
    const booking: BookingPart = {
      kind: 'booking', id: 'p-book', title: '예약', timezone: 'Asia/Seoul',
      fields: [{ id: 'name', label: '이름', type: 'text', required: true, max: 40 }], // 출처: #56621 · sample values
      maxOpenPerVisitor: 3, slotMinutes: 30, resources: ['r1'], // 출처: #56621 · sample values
      hours: { sun: [['10:00', '12:00']], mon: [['10:00', '12:00']], tue: [['10:00', '12:00']], wed: [['10:00', '12:00']], thu: [['10:00', '12:00']], fri: [['10:00', '12:00']], sat: [['10:00', '12:00']] },
      closedDates: [], daysAhead: 7, minMinutesAhead: 0, maxSlots: 4, // 출처: #56621 · sample values
      services: [{ id: 'cut', name: '커트', minutes: 30 }], // 출처: #56621 · sample values
    };
    const ko = runInFakeDom(extractScript(partScreen([booking], true)), { lang: 'ko', sectionId: 'p-book' });
    expect(ko.section.textContent).toContain('지금은 페이지가 닫혀 있습니다.');
    expect(ko.section.findAll((n) => n.tagName === 'BUTTON')).toHaveLength(0);

    const en = runInFakeDom(extractScript(partScreen([booking], true)), { lang: 'en', sectionId: 'p-book' });
    expect(en.section.textContent).toContain('This page is closed right now.');
    expect(en.section.findAll((n) => n.tagName === 'BUTTON')).toHaveLength(0);
  });
});
