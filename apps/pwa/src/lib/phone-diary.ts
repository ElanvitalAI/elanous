'use client';

// PHONE-DIARY — what happened on this phone, written by the page itself: names, times and numbers of src/phone-diary/words.ts and nothing else. It stays
// on the phone, goes only to the computer the phone is connected to, and only where that is switched on. The computer may ask back for a few harmless things.
import { DIARY_BUTTONS, DIARY_ORDERS, DIARY_SCREENS, DIARY_WORDS, DIARY_WORK, diaryRow, type DiaryAnswer, type DiaryFunction, type DiaryOrder, type DiaryRow, type DiaryWhat } from '../../../../src/phone-diary/words';
import { sayLine } from '../../../../src/phone-diary/say';
import { BEFORE_UPDATE, UNSAVED_CHECK_EVENT } from './unsaved-check';

export const DIARY_CHANGED = 'elanous:diary-changed';
/** The person sees one line «there is a newer app». */
export const DIARY_UPDATE_ASKED = 'elanous:diary-update-asked';
/** Every open line to the computer is given up and opened again. */
export const RECONNECT_NOW = 'elanous:reconnect-now';

type Values = Readonly<Record<string, string | number | boolean | undefined>>;
type Work = (typeof DIARY_WORK)[number];
type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;
/** `answer`: null when the computer could not be reached. */
export type DiaryRoad = (body: string) => Promise<DiaryAnswer | 'refused' | null>;

const AT = 'elanous.diary.', BOOK = `${AT}book.`;
const PAGE_ROWS = 100, ROWS_KEPT = 2_000, SEND_MOST = 300, KEEP_MS = 7 * 86_400_000, SAME_MS = 60_000, ORDERS_KNOWN = 30, ROUNDS = 12; // not-policy: what a page may keep in the browser's small store
const hex = (length: number): string => Array.from(crypto.getRandomValues(new Uint8Array(length / 2)), (byte) => byte.toString(16).padStart(2, '0')).join('');

export class PhoneDiary {
  private book = hex(12);
  private mine: DiaryRow[] = [];
  private sending: Promise<void> | null = null;
  private readonly errors = new Map<string, number>();
  /** Set by the start: carries out what the computer asked. */
  carryOut: (order: DiaryOrder) => 'done' | 'typing' | 'unknown' | 'failed' = () => 'unknown';
  changed: () => void = () => {};
  /** The computer answered just now. */
  reached: () => void = () => {};
  private asked = false;

  constructor(private readonly store: Store, private road: DiaryRoad | null = null, private readonly now: () => number = Date.now) {}
  setRoad(road: DiaryRoad | null): void { this.road = road; }

  private read<T>(name: string, otherwise: T): T { try { const text = this.store.getItem(AT + name); return text ? JSON.parse(text) as T : otherwise; } catch { return otherwise; } }
  private write(name: string, value: unknown): void { try { this.store.setItem(AT + name, JSON.stringify(value)); } catch { this.makeRoom(true); } }
  private books(): string[] {
    const found: string[] = [];
    for (let at = 0; at < this.store.length; at += 1) { const key = this.store.key(at); if (key?.startsWith(BOOK)) found.push(key.slice(BOOK.length)); }
    return found;
  }
  /** A page writes only into its own book, so two pages of the app never write over each other. */
  private rowsOf(book: string): DiaryRow[] { return this.read<unknown[]>(`book.${book}`, []).flatMap((row) => diaryRow(row) ?? []); }

  note(what: DiaryWhat, values: Values = {}): void {
    if (this.mine.length >= PAGE_ROWS) { this.book = hex(12); this.mine = []; this.makeRoom(); }
    const row = diaryRow({ ...values, book: this.book, n: this.mine.length + 1, at: this.now(), what });
    if (!row) return;
    this.mine.push(row);
    // At once: a page that ends in the next moment has its last step written down.
    this.write(`book.${this.book}`, this.mine);
    this.changed();
  }
  /** The same fault over and over is one row a minute. */
  fault(of: 'page' | 'load' | 'promise', error: unknown, place = ''): void {
    const { name, stack } = (error ?? {}) as { name?: unknown; stack?: unknown };
    const kinds = DIARY_WORDS.error.kind as readonly string[], kind = typeof name === 'string' && kinds.includes(name) ? name : 'other';
    const where = place || (/[\w~.-]+\.js:\d+:\d+/.exec(String(stack ?? ''))?.[0] ?? ''), key = `${of} ${kind} ${where}`;
    if (this.now() - (this.errors.get(key) ?? 0) < SAME_MS) return;
    this.errors.set(key, this.now());
    this.note('error', { of, kind, where });
  }
  begin(work: Work): void { this.write('open', { work, at: this.now() }); if (work === 'draw' || work === 'capture' || work === 'share' || work === 'upload') this.note(work, { step: 'begin' }); }
  end(work: Work, step: 'done' | 'failed' | 'stopped', values: Values = {}): void {
    const open = this.read<{ work?: string; at?: number } | null>('open', null);
    if (open?.work === work) this.write('open', null);
    if (work === 'draw' || work === 'capture' || work === 'share' || work === 'upload') this.note(work, { ...values, step, ...(open?.work === work && open.at ? { ms: this.now() - open.at } : {}) });
  }

  rows(): DiaryRow[] { return this.books().flatMap((book) => this.rowsOf(book)).sort((a, b) => a.at - b.at || a.n - b.n); }
  /** The last step before this page, for the start: was there a goodbye? */
  before(): { last: DiaryRow | null; screen?: string; work?: Work } {
    const rows = this.rows(), open = this.read<{ work?: Work } | null>('open', null);
    return { last: rows.at(-1) ?? null, screen: rows.filter((row) => row.what === 'screen').at(-1)?.to as string | undefined, ...(open?.work && DIARY_WORK.includes(open.work) ? { work: open.work } : {}) };
  }
  opened(earlier: ReturnType<PhoneDiary['before']>, alone: boolean): void {
    const { last, screen, work } = earlier;
    this.write('open', null);
    if (!last || !alone || this.now() - last.at > KEEP_MS) return;
    // iOS may end an app it has put away, and that is no fault: only work that was open then is told.
    const front = last.what !== 'app.away';
    if (front || work) this.note('app.cut', { ...(work || screen ? { during: work ?? screen } : {}), front, ms: this.now() - last.at });
  }

  clear(): void { for (const book of this.books()) this.store.removeItem(BOOK + book); this.store.removeItem(`${AT}sent`); this.book = hex(12); this.mine = []; this.changed(); }
  private makeRoom(full = false): void {
    const old = this.books().filter((book) => book !== this.book).map((book) => ({ book, rows: this.rowsOf(book) })).sort((a, b) => (a.rows.at(-1)?.at ?? 0) - (b.rows.at(-1)?.at ?? 0));
    let kept = old.reduce((sum, one) => sum + one.rows.length, 0), gone = 0;
    for (const [at, one] of old.entries()) {
      if ((one.rows.at(-1)?.at ?? 0) >= this.now() - KEEP_MS && kept <= ROWS_KEPT && !(full && at === 0)) break;
      this.store.removeItem(BOOK + one.book);
      kept -= one.rows.length; gone += one.rows.length;
    }
    if (gone && !full) this.note('left-out', { count: gone });
  }

  // ── To the computer ──
  choice(): boolean | null { return this.read<boolean | null>('choice', null); }
  /** The person decides; without a decision it is off, except on the phones of a headquarters (the computer says so). */
  sends(): boolean { return this.choice() ?? this.read<boolean>('standard', false); }
  choose(on: boolean): void { this.note('press', { on: on ? 'diary-on' : 'diary-off' }); this.write('choice', on); this.changed(); if (on) void this.flush(); }
  /** The app around this page keeps the person's decision. */
  adopt(on: unknown): void { if (typeof on !== 'boolean' || on === this.choice()) return; this.write('choice', on); this.changed(); }
  flush(): Promise<void> { return this.sending ??= this.sendAll().finally(() => { this.sending = null; }); }

  private async sendAll(): Promise<void> {
    if (!this.road || this.choice() === false) return;
    for (let round = 0; round < ROUNDS; round += 1) {
      // Off, and nobody switched it on: one question after the start whether this is a headquarters, and then silence.
      if (!this.sends() && this.asked) return;
      const on = this.sends(), sent = this.read<Record<string, number>>('sent', {});
      const rows = on ? this.rows().filter((row) => row.n > (sent[row.book] ?? 0)).slice(0, SEND_MOST) : [];
      const answer = await this.road(JSON.stringify({ now: this.now(), rows })).catch(() => null);
      if (!answer || answer === 'refused') return;
      this.asked = true;
      this.reached();
      this.write('standard', answer.standard === true);
      if (rows.length) {
        const now = this.read<Record<string, number>>('sent', {}), there = new Set(this.books());
        for (const row of rows) now[row.book] = Math.max(now[row.book] ?? 0, row.n);
        this.write('sent', Object.fromEntries(Object.entries(now).filter(([book]) => there.has(book))));
      }
      // Switched off by the person: the computer neither hears nor asks anything.
      if (!this.sends()) return;
      const asked = this.orders(answer.orders);
      if (!asked && on && rows.length < SEND_MOST) return;
      if (!asked && !on && !this.rows().length) return;
    }
  }
  /** Each once, however often it is asked. True: there is something new to tell. */
  private orders(orders: readonly DiaryOrder[]): boolean {
    const known = this.read<string[]>('orders', []), fresh = (Array.isArray(orders) ? orders : []).filter((order) => typeof order?.id === 'string' && !known.includes(order.id));
    for (const order of fresh) {
      known.push(order.id);
      this.write('orders', known.slice(-ORDERS_KNOWN));
      let end: 'done' | 'typing' | 'unknown' | 'failed' = 'unknown';
      try { if ((DIARY_ORDERS as readonly string[]).includes(order.act)) end = this.carryOut(order); } catch { end = 'failed'; }
      this.note('order', { id: order.id, act: order.act, end });
    }
    return fresh.length > 0;
  }

  offs(): DiaryFunction[] { return this.read<DiaryFunction[]>('off', []); }
  switchFunction(name: DiaryFunction, on: boolean): void { this.write('off', on ? this.offs().filter((one) => one !== name) : [...new Set([...this.offs(), name])]); this.changed(); }
}

// ── In the page of the phone app ──
let kept: PhoneDiary | null = null;
const inApp = (): boolean => typeof document !== 'undefined' && document.documentElement?.hasAttribute?.('data-phone-app') === true;
/** null outside the phone app: a browser on a computer keeps no diary. */
export function phoneDiary(): PhoneDiary | null {
  if (kept || !inApp()) return kept;
  try { kept = new PhoneDiary(window.localStorage); } catch { return null; }
  return kept;
}
/** The app shows «진단 기록» itself, its own rows and those of the page together. */
export const appHasDiary = (): boolean => typeof document !== 'undefined' && document.documentElement?.hasAttribute?.('data-phone-diary') === true;
/** Switched off from the computer because this build has a fault there. */
export const switchedOff = (name: DiaryFunction): boolean => phoneDiary()?.offs().includes(name) ?? false;

const PRESSED: readonly (readonly [string, (typeof DIARY_BUTTONS)[number]])[] = [['[data-elanous-draw]', 'draw'], ['[data-elanous-list-door]', 'chat-list'], ['[data-elanous-live]', 'live-talk'],
  ['[data-el="share.send"]', 'share-send'], ['[data-el="shared.open"]', 'shared-open'], ['[data-el="shared.save"]', 'shared-save'], ['[data-el="tool-approval.more"]', 'approve-more']];
const net = (): Values => typeof navigator !== 'undefined' && navigator.onLine === false ? { net: 'none' } : {};
const screenOf = (path: string): string => { const first = path.replace(/^\/app(?=\/|$)/, '').split('/')[1] ?? ''; return first === '' ? 'chat' : first === 'term' ? 'terminal' : (DIARY_SCREENS as readonly string[]).includes(first) ? first : 'other'; };
const PAGE = (process.env.NEXT_PUBLIC_BUILD_SHA ?? '').slice(0, 10);

const OFFLINE = 'socket offline';
/** What the page already says to its own log, heard by name. The log's free text is not read further than for the reason of a lost line. */
export function hearPage(diary: PhoneDiary): (category: string, data: unknown) => void {
  let lost = 0, tries = 0, noNetwork = false;
  const back = (): void => { if (lost) diary.note('line.back', { ms: Date.now() - lost, tries, ...net() }); lost = 0; tries = 0; noNetwork = false; };
  // A line that outlived the hole in the network never opens again: an answer of the computer ends that one.
  diary.reached = () => { if (noNetwork && navigator.onLine !== false) back(); };
  return (category, data) => {
    const said = (data ?? {}) as { state?: unknown; reason?: unknown; size?: unknown };
    if (category === 'webterm.acp.state') {
      if (said.state === 'OPEN') { back(); return; }
      const reason = String(said.reason ?? '');
      // «released» and «disposed» are the page's own doing.
      if ((said.state !== 'FAILED' && said.state !== 'CLOSED') || !/^socket |auth_failed/.test(reason) || /: 1000\b/.test(reason)) return;
      if (lost) { tries += 1; noNetwork &&= reason === OFFLINE; return; }
      lost = Date.now(); noNetwork = reason === OFFLINE;
      const why = navigator.onLine === false ? 'no-network' : /auth_failed|\b1008\b|\b401\b/.test(reason) ? 'refused' : /before open/.test(reason) ? 'no-answer' : 'cut';
      diary.note('line.lost', { why, ...net() });
    } else if (category === 'webterm.attach.upload.begin') diary.begin('upload');
    else if (category === 'webterm.attach.upload.ok') diary.end('upload', 'done', typeof said.size === 'number' ? { bytes: said.size } : {});
    else if (category === 'webterm.attach.upload.error' || category === 'webterm.attach.upload.exception') diary.end('upload', 'failed');
  };
}

/** Does another page of the app live right now? Then a last row without a goodbye is its own, and nothing was cut off. */
async function aloneHere(): Promise<{ alone: boolean; stop: () => void }> {
  if (typeof BroadcastChannel === 'undefined') return { alone: true, stop: () => {} };
  const line = new BroadcastChannel('elanous-diary'), me = hex(12);
  let other = false;
  line.onmessage = ({ data }: MessageEvent<{ ask?: string; here?: string }>) => { if (data?.ask && data.ask !== me) line.postMessage({ here: me }); else if (data?.here && data.here !== me) other = true; };
  line.postMessage({ ask: me });
  await new Promise((done) => setTimeout(done, 300)); // wait-reason: another page of the same app answers within milliseconds
  return { alone: !other, stop: () => line.close() };
}

const SOON_MS = 2_000, LOOK_MS = 60_000, APP_LINES = 400; // not-policy: a few rows go together; a phone in front asks once a minute
/** Once, in the layout. Returns how to stop. */
export function startPhoneDiary(diary: PhoneDiary, listen: (tap: ((category: string, data: unknown) => void) | null) => void): { stop: () => void; screen: (path: string) => void } {
  const earlier = diary.before(), began = Date.now(), page = PAGE ? { page: PAGE } : {};
  diary.changed = () => { window.dispatchEvent(new Event(DIARY_CHANGED)); };
  let screen = '', since = began, awayAt = 0, soon: ReturnType<typeof setTimeout> | undefined, off = (): void => {}, stopped = false;
  const send = (): void => { if (typeof document === 'undefined' || document.visibilityState !== 'hidden') void diary.flush(); };
  const later = (): void => { soon ??= setTimeout(() => { soon = undefined; send(); }, SOON_MS); }; // wait-reason: rows of one moment go in one sending
  const typed = (): boolean => !window.dispatchEvent(new CustomEvent(UNSAVED_CHECK_EVENT, { cancelable: true, detail: BEFORE_UPDATE }));
  diary.carryOut = (order) => {
    if (order.act === 'state') diary.note('state', { screen: screen || 'other', line: navigator.onLine !== false, front: document.visibilityState !== 'hidden', typed: typed(), off: diary.offs()[0] ?? 'none', ...page, ...net() });
    else if (order.act === 'reconnect') window.dispatchEvent(new Event(RECONNECT_NOW));
    else if (order.act === 'update') window.dispatchEvent(new Event(DIARY_UPDATE_ASKED));
    else if (order.act === 'reload') {
      // Asked and done in one step, so nothing can be typed in between. The row that it was done is kept and goes out with the page that comes back.
      if (typed()) return 'typing';
      window.location.reload();
    } else if (order.act === 'off' || order.act === 'on') { if (!order.of) return 'unknown'; diary.switchFunction(order.of, order.act === 'on'); }
    else if (order.act !== 'send') return 'unknown';
    return 'done';
  };
  const away = (): void => { if (!awayAt) { awayAt = Date.now(); diary.note('app.away', { ms: awayAt - since }); void diary.flush(); } };
  const back = (): void => { if (awayAt) { diary.note('app.back', { ms: Date.now() - awayAt }); since = Date.now(); awayAt = 0; } send(); };
  const seen = (): void => { if (document.visibilityState === 'hidden') away(); else back(); };
  const fault = (event: ErrorEvent): void => { if (event.message !== 'ResizeObserver loop completed with undelivered notifications.') diary.fault('page', event.error, event.filename ? `${event.filename.split(/[?#]/)[0]!.split('/').at(-1)}:${event.lineno}:${event.colno}` : ''); };
  const promise = (event: PromiseRejectionEvent): void => { if ((event.reason as { name?: unknown } | null)?.name !== 'AbortError') diary.fault('promise', event.reason); };
  const press = (event: Event): void => { const on = PRESSED.find(([where]) => (event.target as Element | null)?.closest?.(where)); if (on) diary.note('press', { on: on[1] }); };
  const changed = (): void => later();
  document.addEventListener('visibilitychange', seen); window.addEventListener('pagehide', away); window.addEventListener('pageshow', back); window.addEventListener('online', send);
  window.addEventListener('error', fault); window.addEventListener('unhandledrejection', promise); document.addEventListener('click', press, true); window.addEventListener(DIARY_CHANGED, changed);
  const hear = hearPage(diary), offline = (): void => hear('webterm.acp.state', { state: 'FAILED', reason: OFFLINE });
  window.addEventListener('offline', offline);
  const look = setInterval(send, LOOK_MS); // wait-reason: a phone in front hears within a minute what the computer asks
  listen(hear);
  // The app of build 12 and later: one place for the person's decision, one list, one press that clears both.
  const app = window as unknown as { elanousDiary?: unknown; elanousDiaryChoice?: unknown };
  const choose = (on: unknown): void => { document.documentElement.setAttribute('data-phone-diary', ''); diary.adopt(on); diary.changed(); };
  app.elanousDiary = { choose, clear: () => diary.clear(), lines: () => diary.rows().slice(-APP_LINES).map(({ at, what, book: _book, n: _n, ...values }) => ({ at, what, say: sayLine({ what, values: values as Record<string, string | number | boolean> }) })) };
  if ('elanousDiaryChoice' in app) choose(app.elanousDiaryChoice);
  diary.note('app.start', page);
  void aloneHere().then(({ alone, stop }) => { if (stopped) { stop(); return; } off = stop; diary.opened(earlier, alone); send(); });
  return {
    screen: (path) => { const to = screenOf(path); if (to === screen) return; diary.note('screen', { to }); screen = to; },
    stop: () => {
      away(); stopped = true; delete app.elanousDiary; off(); clearInterval(look); window.removeEventListener('offline', offline); clearTimeout(soon); listen(null);
      document.removeEventListener('visibilitychange', seen); window.removeEventListener('pagehide', away); window.removeEventListener('pageshow', back); window.removeEventListener('online', send);
      window.removeEventListener('error', fault); window.removeEventListener('unhandledrejection', promise); document.removeEventListener('click', press, true); window.removeEventListener(DIARY_CHANGED, changed);
    },
  };
}
