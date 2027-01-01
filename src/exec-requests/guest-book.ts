// «방명록에 … 남겨 줘»: one line of a guest, read by the person's own AI, kept in one page that can be printed, and shown only after that.
// The AI only points at words of the sentence and says whether they may stand on a wall; what is kept is checked here once more, by rule.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { debug } from '../debug/log.js';
import type { InProcessHandler } from '../graph-runner/in-process-registry.js';
import { nothingElse, oneInEnglish, onlySaid, upTo } from './one-task.js';
import { withFileLockSync } from '../storage/file-lock.js';

export const GUEST_BOOK_GRAPH = 'guest-book';
/** What every screen says of such a sentence until its line has passed. Never the sentence itself. */
export const GUEST_BOOK_WAITS = '방명록 한 줄';
/** What the one who does it is seen doing. */
export const GUEST_BOOK_STEP = '읽어 보고 남기기';
export const NOT_SHOWN = '이 말은 화면에 올리지 않았습니다. 다른 말로 남겨 주세요.';
export const NO_WORDS = '남길 말을 함께 말해 주세요. 예: 방명록에 축하합니다 라고 남겨 줘';
const LINE_MOST = 80; // not-policy: one line that is read from across a room
const NAME_MOST = 12; // not-policy: a first name, not an address

const ABOUT = /방명록|guest\s?book/iu;
// A guest often says who he is at the end: «… 남겨 줘. 나는 민지야», «… 남겨 줘, 민지».
export const WHO = String.raw`(?:[\s.,!~]+(?:(?:나는|난|저는|전|제\s?이름은|내\s?이름은|이름은)\s.{1,16}|[^\s.,!?~]{1,8}))?`;
const WISH = new RegExp(String.raw`(?:방명록에.*(?:남겨|적어|써|올려)\s*(?:주세요|주십시오|줄래요|줄래|줘요|줘|둬)${WHO}|(?:write|leave|put|add)\b.*\bguest\s?book.{0,24})[\s.!~?]*$`, 'isu');
/** A sentence that touches the guest book may hold words nobody has checked yet. */
export const aboutGuestBook = (text: string): boolean => ABOUT.test(text);
/** Said plainly enough that no AI has to plan it. Everything else about a guest book still goes to the planner. */
export const guestBookWish = (text: string): boolean => (WISH.test(text.trim()) && one(text.trim())) || text.trim() === GUEST_BOOK_WAITS;
/** One line and nothing else: with a second task beside it the planner has to keep both. */
function one(text: string): boolean {
  if (!text.includes('방명록에')) return oneInEnglish(text);
  const front = text.slice(0, text.indexOf('방명록에')), words = upTo(text, /(?:남겨|적어|써|올려)\s*(?:주|줘|줄|둬)/gu);
  return onlySaid(words) && (/고\s*$|[»”"]\s*$/u.test(front) && !/하고\s*$/u.test(front) ? true : nothingElse(front));
}

/** What a screen may say of a request: its checked line, or only that a line was left. null = not a line for the guest book. */
export function publicWords(w: { readonly text: string; readonly status: string; readonly summary: string; readonly graphs: readonly string[] }): string | null {
  // Until a plan stands, a mention is enough: a guest's sentence may stand in it. With another graph it is an ordinary request that only speaks of the book.
  const planned = w.graphs.some(Boolean); if (planned ? !w.graphs.includes(GUEST_BOOK_GRAPH) : !aboutGuestBook(w.text)) return null;
  const only = w.graphs.length > 0 && w.graphs.every((id) => id === GUEST_BOOK_GRAPH);
  return only && w.status === 'done' && w.summary && w.summary !== NOT_SHOWN && w.summary !== NO_WORDS ? w.summary : GUEST_BOOK_WAITS;
}

export const guestBookFile = (root: string): string => join(root, 'guest-book', 'guest-book.html');
export const guestBookLock = (root: string): string => join(root, '.guest-book.lock');
const HEAD = `<!doctype html><html lang="ko"><meta charset="utf-8"><title>방명록</title><style>
@page{margin:18mm}body{font-family:Pretendard,"Apple SD Gothic Neo","Malgun Gothic",sans-serif;color:#111;max-width:170mm;margin:0 auto;padding:12mm 0}
h1{font-size:28pt;margin:0 0 10mm}p{font-size:15pt;line-height:1.5;margin:0;padding:4mm 0;border-bottom:1px solid #ccc;break-inside:avoid}small{display:block;font-size:10pt;color:#555}
</style><h1>방명록</h1>
`;
const plain = (text: string): string => text.replace(/\s+/gu, ' ').trim();
const bare = (text: string): string => plain(text).replace(/[\s"'«»“”‘’.,!?~]/gu, '').toLowerCase();
const html = (text: string): string => text.replace(/[&<>"]/gu, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
/** Words of the sentence itself, whatever stands between them. */
export const standsIn = (ask: string, words: string): boolean => bare(words) !== '' && bare(ask).includes(bare(words));
/** A way to reach or find somebody never goes on a wall, whatever the AI said. */
export const REACH = /https?:|www\.|\S@\S|@\w|\d(?:[\s.-]?\d){6,}|[가-힣](?:시|도|구|군|동|읍|면)\s+[가-힣\d]+(?:로|길|동|리)\s*\d|\d+\s*번지|\d+\s*동\s*\d+\s*호|[\p{Cc}\p{Cf}]/u;

export type Kept = { readonly ok: true; readonly shown: string } | { readonly ok: false; readonly say: string };
/** The line as it may stand on the wall, or why not. Both the words and the name must be words the guest said. */
export function checkedLine(ask: string, read: { readonly verdict?: unknown; readonly line?: unknown; readonly guest?: unknown }): Kept & { readonly line?: string; readonly guest?: string } {
  const line = typeof read.line === 'string' ? plain(read.line) : '', guest = typeof read.guest === 'string' ? plain(read.guest) : '', own = (words: string): boolean => standsIn(ask, words);
  if (read.verdict === 'empty') return { ok: false, say: NO_WORDS };
  if (read.verdict !== 'yes' || !own(line) || [...line].length > LINE_MOST || REACH.test(line)) return { ok: false, say: NOT_SHOWN };
  const named = guest && own(guest) && [...guest].length <= NAME_MOST && !REACH.test(guest) && !/\d/u.test(guest) ? guest : '';
  return { ok: true, shown: named ? `${line} (${named})` : line, line, ...(named ? { guest: named } : {}) };
}

/** One line more in the page, once for each run. */
export function keepLine(root: string, runId: string, line: string, guest?: string): void {
  const file = guestBookFile(root), mark = `data-run="${html(runId)}"`;
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  withFileLockSync(guestBookLock(root), () => {
    try { writeFileSync(file, HEAD, { flag: 'wx', mode: 0o600 }); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    const when = new Date().toLocaleString('ko-KR', { month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    if (!readFileSync(file, 'utf8').includes(mark)) appendFileSync(file, `<p ${mark}>${html(line)}<small>${guest ? `${html(guest)}, ` : ''}${html(when)}</small></p>\n`);
  }, { breakDeadHolder: true, staleMs: Infinity });
}

/** The step after the reading: keep the line, then say it. A run that is taken up again keeps nothing twice. */
export const guestBookKeep: InProcessHandler = (ctx) => {
  const input = (ctx.graphInput ?? ctx.input) as { ask?: unknown } | null, ask = typeof input?.ask === 'string' ? input.ask : '';
  const got = checkedLine(ask, (ctx.outputs.read ?? {}) as Record<string, unknown>);
  if (!got.ok) { debug.log('exec-requests', 'guest-book', { kept: false, runId: ctx.runId }); return { ok: true, outcome: 'done', result: { summary: got.say } }; }
  keepLine(ctx.stateRoot ?? effectiveInstanceRoot(), ctx.runId, got.line!, got.guest);
  debug.log('exec-requests', 'guest-book', { kept: true, runId: ctx.runId });
  return { ok: true, outcome: 'done', result: { text: got.shown, summary: got.shown } };
};
