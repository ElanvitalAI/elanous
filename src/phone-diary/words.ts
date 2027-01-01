// PHONE-DIARY — the only words a phone's diary knows. Names, times and numbers: a row holds one of these names and only values of these kinds, so
// what a person wrote, a file, an address, a place or a key has no field to stand in. The page, the computer and (by a test) the phone app use this one list.
// No imports: the browser takes this file as it is.
export const PHONE_DIARY_PATH = '/v1/phone/diary';

/** `n`: a number · `yes`: yes or no · `build`: «0.4.33», «11» or the short mark of our code · `code`: a file of ours with its line · `id`: the number of an order · a list: one of these words. */
export type DiaryKind = 'n' | 'yes' | 'build' | 'code' | 'id' | readonly string[];

const NET = ['wifi', 'cell', 'wire', 'none', 'unknown'] as const;
const STEP = ['begin', 'done', 'failed', 'stopped'] as const;
export const DIARY_SCREENS = ['chat', 'terminal', 'apps', 'saved', 'rooms', 'work', 'design', 'automations', 'settings', 'vault', 'home', 'voice-notes', 'scraps', 'share', 'bots', 'agents', 'diary', 'other'] as const;
/** Work that can be cut off in the middle. */
export const DIARY_WORK = ['draw', 'share', 'upload', 'capture', 'baro', 'live-talk'] as const;
/** Buttons that have a name in our own code. */
export const DIARY_BUTTONS = ['send', 'stop', 'draw', 'attach', 'chat-list', 'new-chat', 'live-talk', 'share-send', 'shared-open', 'shared-save', 'approve-more', 'diary-clear', 'diary-on', 'diary-off'] as const;
/** What a computer may ask of a phone. Nothing here looks at the screen, opens the microphone, presses, answers a question or reads a file. */
export const DIARY_ORDERS = ['state', 'send', 'reload', 'reconnect', 'off', 'on', 'update'] as const;
export type DiaryOrderName = (typeof DIARY_ORDERS)[number];
/** What «off» can switch off when a build is faulty. No check, lock or question of the person is among them. */
export const DIARY_FUNCTIONS = ['draw'] as const;
export type DiaryFunction = (typeof DIARY_FUNCTIONS)[number];

export const DIARY_WORDS = {
  'app.start': { build: 'build', page: 'build', ms: 'n' },
  'app.away': { ms: 'n' },
  'app.back': { ms: 'n' },
  // The app or its page was gone without a goodbye. `front`: it stood in front then. `of`: the app itself says it, and not only its page.
  'app.cut': { of: ['app'], during: [...DIARY_WORK, ...DIARY_SCREENS], front: 'yes', ms: 'n' },
  'line.lost': { why: ['no-network', 'no-answer', 'refused', 'cut', 'unknown'], net: NET },
  'line.back': { ms: 'n', net: NET, tries: 'n' },
  'screen': { to: DIARY_SCREENS, ms: 'n' },
  'press': { on: DIARY_BUTTONS },
  'error': { of: ['page', 'app', 'load', 'promise'], kind: ['TypeError', 'ReferenceError', 'RangeError', 'SyntaxError', 'NetworkError', 'AbortError', 'QuotaExceededError', 'ChunkLoadError', 'Error', 'other', 'Crash', 'Hang', 'Memory', 'PageEnded'], where: 'code', code: 'n' },
  'notice.got': { kind: ['question', 'news', 'other'] },
  'notice.opened': { kind: ['question', 'news', 'other'] },
  'notice.answered': { kind: ['question', 'news', 'other'] },
  'draw': { step: STEP, ms: 'n' },
  'share': { step: STEP, ms: 'n', bytes: 'n', tries: 'n', net: NET },
  'upload': { step: STEP, ms: 'n', bytes: 'n' },
  'capture': { step: STEP, ms: 'n' },
  'baro': { step: STEP, by: ['phone', 'server', 'place', 'inside', 'time'], count: 'n', ms: 'n' },
  'permission': { of: ['notices', 'camera', 'microphone', 'photos', 'place', 'network', 'motion'], on: 'yes' },
  'device': { battery: 'n', saving: 'yes', net: NET, free: 'n' },
  // The answer to «state».
  'state': { screen: DIARY_SCREENS, line: 'yes', net: NET, front: 'yes', typed: 'yes', off: [...DIARY_FUNCTIONS, 'none'], build: 'build', page: 'build' },
  'order': { id: 'id', act: DIARY_ORDERS, end: ['done', 'typing', 'unknown', 'failed'] },
  // Rows that were taken out because the diary was full.
  'left-out': { count: 'n' },
} as const satisfies Record<string, Record<string, DiaryKind>>;
export type DiaryWhat = keyof typeof DIARY_WORDS;

/** One line: book and number make it one of its kind, however often it is sent. */
export interface DiaryRow { readonly book: string; readonly n: number; readonly at: number; readonly what: DiaryWhat; readonly [value: string]: string | number | boolean }

export const DIARY_BOOK = /^[0-9a-f]{12}$/;
const BUILD = /^(?:\d{1,4}(?:\.\d{1,5}){0,3}|[0-9a-f]{7,12})$/;
// The files a build makes: a word of the maker of the page or a number, then its hash; and Swift files, whose names stand in our own code.
const CODE = /^(?:(?:(?:page|layout|main|main-app|framework|webpack|polyfills|error|not-found|\d{1,6}|[0-9a-f]{8})[-.])?[0-9a-f]{8,20}\.js|[A-Z][A-Za-z]{2,40}\.swift):\d{1,7}(?::\d{1,7})?$/;
const fits = (kind: DiaryKind, value: unknown): boolean => typeof kind !== 'string' ? kind.includes(value as string)
  : kind === 'n' ? typeof value === 'number' && Number.isFinite(value) && Math.abs(value) < 1e13
    : kind === 'yes' ? typeof value === 'boolean'
      : typeof value === 'string' && (kind === 'build' ? BUILD : kind === 'id' ? DIARY_BOOK : CODE).test(value);

/** A row of the list, with only its own values; what does not fit is left out, never shortened or rewritten. `null`: no such row. */
export function diaryRow(from: unknown): DiaryRow | null {
  const row = from as Record<string, unknown> | null;
  if (!row || typeof row !== 'object' || typeof row.what !== 'string' || !Object.hasOwn(DIARY_WORDS, row.what)) return null;
  if (typeof row.book !== 'string' || !DIARY_BOOK.test(row.book) || !Number.isSafeInteger(row.n) || (row.n as number) < 1 || !Number.isSafeInteger(row.at) || (row.at as number) < 1) return null;
  const kinds = DIARY_WORDS[row.what as DiaryWhat] as Record<string, DiaryKind>;
  const values = Object.entries(kinds).filter(([name, kind]) => fits(kind, row[name])).map(([name]) => [name, row[name]] as const);
  return { ...Object.fromEntries(values), book: row.book, n: row.n as number, at: row.at as number, what: row.what as DiaryWhat } as DiaryRow;
}

export interface DiaryOrder { readonly id: string; readonly act: DiaryOrderName; readonly of?: DiaryFunction }
/** What the computer answers. `standard`: does a phone here send without having been switched on? */
export interface DiaryAnswer { readonly ok: true; readonly standard: boolean; readonly orders: readonly DiaryOrder[] }
