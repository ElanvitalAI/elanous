// BOOK-ON-WINDOWS-SAYS-WHAT-IS-MISSING — S: the book renderer is Python with Typst and two packages. C (12-30, a clean Windows 11):
// it was started by the name `python3`, which no Windows has, so making a book ended with «Executable not found in $PATH: "python3"»
// although Elanous' own Python was on the PC. Q: what does the person read? A: which pieces this computer lacks, and that the rest of
// Elanous works. The renderer runs with Elanous' own Python. Mac and Linux start it as before.
import { resolvePython } from '../../python/resolve-python.js';
import type { BookforgeWindowsReady } from '../../platform/windows-bookforge.js';

export interface BookforgePieces {
  platform?: NodeJS.Platform;
  /** Elanous' Python on this PC (never the Store's `python3.exe` door) · null = none */
  python?: () => string | null;
  locale?: string;
}
export type BookforgeStart = { command: string; lead: string[]; env?: NodeJS.ProcessEnv } | { why: string };

export function bookforgeMissingLine(missing: readonly string[], locale = Intl.DateTimeFormat().resolvedOptions().locale): string {
  return locale.toLowerCase().startsWith('ko')
    ? `이 컴퓨터에는 책 만들기에 필요한 것이 아직 없어요: ${missing.join(', ')}. 엘라누스의 다른 기능은 그대로 쓸 수 있어요.`
    : `Making a book needs pieces this computer does not have yet: ${missing.join(', ')}. Everything else in Elanous works.`;
}

/** Pictures the manuscript names but that are not beside it (or are an address on the internet): named once, the book is made without them. */
export const BOOK_PICTURES_MISSING = (names: readonly string[], locale = Intl.DateTimeFormat().resolvedOptions().locale): string => locale.toLowerCase().startsWith('ko')
  ? `그림 ${names.length}개를 원고 폴더에서 찾지 못해 빼고 만들었어요: ${names.join(', ')}`
  : `${names.length} picture${names.length === 1 ? ' was' : 's were'} not found in the manuscript's folder; the book is made without ${names.length === 1 ? 'it' : 'them'}: ${names.join(', ')}`;

export const BOOK_NOT_CHECKED = (locale = Intl.DateTimeFormat().resolvedOptions().locale): string => locale.toLowerCase().startsWith('ko')
  ? '책을 만들었어요 · 이 컴퓨터에서는 품질 검사를 하지 않았어요'
  : 'The book is made · its quality was not checked on this computer';

/** How the renderer is started here. `posixLead` = the arguments that find a Python 3.10+ on Mac and Linux.
 *  On Windows `ready` brings Typst and markdown-it-py at the first book (BOOK-ON-WINDOWS-MADE-NOT-CHECKED); without it
 *  (the tool's readiness check) only Python is asked for, since the first book brings the rest. */
export async function bookforgeStart(posixLead: readonly string[], deps: BookforgePieces = {},
  ready?: (python: string) => Promise<BookforgeWindowsReady>): Promise<BookforgeStart> {
  if ((deps.platform ?? process.platform) !== 'win32') return { command: 'python3', lead: [...posixLead] };
  const python = (deps.python ?? (() => resolvePython()?.path ?? null))();
  if (!python) return { why: bookforgeMissingLine(['Python'], deps.locale) };
  if (!ready) return { command: python, lead: [] };
  const got = await ready(python);
  return got.ok ? { command: python, lead: [], env: got.env } : { why: got.why };
}
