// A-SUCCESSOR-KEEPS-THE-HOLD. S: a hold stops one pull request until its holder has read it. C (12-31): #62531 was held by DIRECTOR; a fleet repair opened
// #65519 «Continues #62531», #62531 was closed, and #65519 landed with nobody having read it. The hold stood on a closed number, and a closed one is not
// compared (carried-hold.ts, withoutEnded). Q: does this pull request go on with a held one? A: whoever continues or replaces #N keeps the hold of #N, with its
// reason and its holder, until that hold is lifted. Who continues whom is taken from the goal that made it first (the conductor writes it down when the goal
// names its pull request), then from the branch and a line of its own at the start of the text; the last reading of the text is kept, so that the last look before the
// merge, which has only the number, knows it too, and goes when the text says it no more. A record that cannot be read is a hold.
// 세 얼굴: 관측 = the veto «it continues #N, held by X: why» in the decision row · 판단 근거 = land-graph/continues.json ⊕ branch and text ⊕ holds.json ·
//          수복과 인계 = the holder lifts the hold, of #N or of the successor, or #N lands; the next look lets the successor go
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { acquireLockSync } from '../storage/file-lock.js';

/** `of` = the pull requests its goal or proposal made it for; `said` = those its own text named when it was last read, gone when the text says so no more; `goal` = the goal that made it, when one did; `let` = who lifted the hold of this one, and when: that
 *  person has judged the work, so an older hold of the same holder (DIRECTOR: of anybody) on one it continues stops it no more. */
export interface Continues { readonly of: readonly number[]; readonly said?: readonly number[]; readonly goal?: string; readonly let?: Readonly<Record<string, string>>; readonly at: string }
type Book = Record<string, Continues>;
export interface Successor { readonly number: number; readonly title?: string; readonly body?: string; readonly headRef?: string }
type Hold = { readonly reason: string; readonly by: string; readonly at?: string };

export const continuesFile = (stateRoot: string): string => join(stateRoot, 'land-graph', 'continues.json');

const PROPOSAL = /^fleet\/proposal-([1-9]\d*)-[0-9a-f]{12}$/u, PROPOSAL_TITLE = /^fleet proposal for #([1-9]\d*)$/iu;
/** «Continues #1», «Replaces #1, #2 and #3 (closed)», «- Supersedes: PR #1»: a line of its own that begins with it. A sentence that speaks about it is none. */
const NAMED = /^\s*(?:[-*+] )?(?:continues|replaces|supersedes|takes over(?: from)?)\s*:?\s+((?:pull request |pr )?#[1-9]\d*(?:\s*(?:,|and|&|\+|·)\s*(?:and )?#[1-9]\d*)*)\s*(?:$|[.;:,(–—])/iu;
/** A goal whose name carries the pull request it was made for. */
const GOAL_FOR = /^(?:LAND-REPAIR|FINISH-PR)-([1-9]\d*)(?:-|$)/u;

/** What the branch, the title and the opening of the text say. The opening is what stands before the first heading; a quoted or crossed-out line, and one
 *  in a code fence, is no statement of this pull request. */
export function namedByItself(pr: Successor): number[] {
  const text = (pr.body ?? '').replace(/```[\s\S]*?(?:```|$)|~~[\s\S]*?~~/gu, ' '), opening = text.split(/^#{1,6}\s/mu, 1)[0]!;
  const own = [PROPOSAL.exec(pr.headRef ?? '')?.[1], PROPOSAL_TITLE.exec((pr.title ?? '').trim())?.[1],
    ...opening.split(/\r?\n/u).flatMap(line => [...(NAMED.exec(line)?.[1] ?? '').matchAll(/#(\d+)/gu)].map(n => n[1]))];
  return [...new Set(own.filter(n => n !== undefined).map(Number))].filter(n => n !== pr.number);
}
export const goalParent = (goal: string): number | null => { const n = GOAL_FOR.exec(goal)?.[1]; return n ? Number(n) : null; };

let had: { readonly path: string; readonly stamp: string; readonly book: Book } | null = null;
/** null = it is there and cannot be read. */
export function readContinues(stateRoot: string): Book | null {
  const path = continuesFile(stateRoot);
  try {
    const s = statSync(path), stamp = `${s.mtimeMs}/${s.size}/${s.ino}`;
    if (had?.path === path && had.stamp === stamp) return had.book;
    const book = JSON.parse(readFileSync(path, 'utf8')) as Book;
    if (!book || typeof book !== 'object' || Array.isArray(book) || Object.values(book).some(r => !Array.isArray(r?.of) || !Array.isArray(r.said ?? []) || [...r.of, ...r.said ?? []].some(n => !Number.isSafeInteger(n)))) return null;
    had = { path, stamp, book };
    return book;
  } catch (e) { return (e as NodeJS.ErrnoException).code === 'ENOENT' ? {} : null; }
}

/** Keep who continues whom. Written once for each pair; a book that cannot be read is not written over: until it is mended, it holds. */
export function noteContinues(stateRoot: string, rows: readonly { readonly pr: number; readonly of: readonly number[]; readonly goal?: string }[], now = new Date()): void {
  const news = (book: Book) => rows.filter(r => r.of.some(n => n !== r.pr && !book[r.pr]?.of.includes(n)));
  const seen = readContinues(stateRoot);
  if (seen && news(seen).length) write(stateRoot, (book, next) => {
    for (const r of news(book)) next[r.pr] = { ...next[r.pr], of: [...new Set([...next[r.pr]?.of ?? [], ...r.of])].filter(n => n !== r.pr), ...(r.goal ?? next[r.pr]?.goal ? { goal: r.goal ?? next[r.pr]!.goal! } : {}), at: next[r.pr]?.at ?? now.toISOString() };
  });
}
function write(stateRoot: string, change: (book: Book, next: Book) => void): void {
  const path = continuesFile(stateRoot);
  mkdirSync(dirname(path), { recursive: true });
  const unlock = acquireLockSync(`${path}.lock`, { breakDeadHolder: true });
  try {
    const book = readContinues(stateRoot);
    if (!book) return;
    const next: Book = { ...book };
    change(book, next);
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(next)); renameSync(tmp, path);
  } finally { unlock(); }
}
/** Keep what the text says now; what it said before goes. */
function noteSaid(stateRoot: string, pr: number, named: readonly number[], now = new Date()): void {
  const same = (book: Book) => (book[pr]?.said ?? []).join() === named.join(), seen = readContinues(stateRoot);
  if (seen && !same(seen)) write(stateRoot, (book, next) => { if (!same(book)) next[pr] = { ...book[pr] ?? { of: [], at: now.toISOString() }, said: named }; });
}
/** The holder let this pull request go: what it has from older ones is judged with it. `only` = a hold that ended by its own condition: nobody judged anything,
 *  so it counts for the same hold on an older one alone (the conductor copies a hold with its conditions). */
export function noteLetGo(stateRoot: string, pr: number, by: string, now = new Date(), only?: string): void {
  const key = by.trim().toUpperCase() + (only === undefined ? '' : `: ${only}`);
  write(stateRoot, (book, next) => { next[pr] = { ...book[pr] ?? { of: [], at: now.toISOString() }, let: { ...book[pr]?.let, [key]: now.toISOString() } }; });
}
/** The conductor's own record of who continues whom: the goal's name carries the older number, the goal the newer; a proposal has a row of its own. */
export function goalSuccessors(goals: Readonly<Record<string, { readonly pr?: number | null }>>, proposals: Readonly<Record<string, { readonly pr: number }>> = {}): { pr: number; of: number[]; goal?: string }[] {
  const made = Object.entries(goals).flatMap(([goal, g]) => { const of = goalParent(goal); return of && g.pr && g.pr !== of ? [{ pr: g.pr, of: [of], goal }] : []; });
  return [...made, ...Object.entries(proposals).flatMap(([pr, row]) => Number.isSafeInteger(row.pr) && row.pr > 0 && row.pr !== Number(pr) ? [{ pr: Number(pr), of: [row.pr] }] : [])];
}

/** Those that landed: somebody let them, whatever their old hold says. */
function landedOnes(stateRoot: string): ReadonlySet<number> {
  try {
    const rows = JSON.parse(readFileSync(join(stateRoot, 'land-graph', 'ended-holds.json'), 'utf8')) as Record<string, { state?: string } | undefined>;
    return new Set(Object.entries(rows).filter(([, r]) => r?.state === 'MERGED').map(([n]) => Number(n)));
  } catch { return new Set(); }   // none known: an old hold still counts
}

/** The hold this pull request has from one it continues, near or far · null = none. `blocks` = the landing's own reading of a hold (land-graph.ts, holdVerdict). */
export function inheritedHold(stateRoot: string, pr: Successor, holds: Readonly<Record<string, Hold>>, blocks: (h: Hold) => boolean, unreadable: string | null = null): string | null {
  const book = readContinues(stateRoot), named = namedByItself(pr);
  // Only one that surely continues nothing goes on without the record: it is no body's work and its text is here to read.
  if (!book && (pr.body === undefined || !pr.headRef || /^(?:fleet|capsule)\//u.test(pr.headRef))) return 'nobody can tell which pull request it continues (land-graph/continues.json cannot be read), so it counts as held';
  if (book && pr.body !== undefined) { try { noteSaid(stateRoot, pr.number, named); } catch { /* read again from its text next time */ } }
  const olderOf = (n: number): number[] => [...book?.[n]?.of ?? [], ...book?.[n]?.said ?? []];
  const from = [...new Set([...pr.body === undefined ? olderOf(pr.number) : book?.[pr.number]?.of ?? [], ...named])];
  if (!from.length) return null;
  if (unreadable) return `it continues #${from[0]}, and the holds cannot be read, so it counts as held`;
  // Each step carries who let go the ones between: a holder who judged #2 judged what #2 has from #1, for #3 as well.
  type Let = NonNullable<Continues['let']>;
  const letOf = (n: number): Let => book?.[n]?.let ?? {}, landed = landedOnes(stateRoot);
  const next: { n: number; lets: readonly Let[]; way: readonly number[] }[] = from.map(n => ({ n, lets: [letOf(pr.number)], way: [pr.number] }));
  for (let step = next.shift(); step; step = next.shift()) {
    const { n, lets, way } = step;
    if (way.includes(n) || landed.has(n)) continue;
    const h = holds[String(n)];
    const judged = h && [h.by.trim().toUpperCase(), 'DIRECTOR', `${h.by.trim().toUpperCase()}: ${h.reason}`]
      .some(by => lets.some(let_ => let_[by] !== undefined && !(Date.parse(h.at ?? '') > Date.parse(let_[by]!))));
    // «replaced by #THIS» holds the old one back for the sake of this one
    const forThis = h && new RegExp(`replaced by #${pr.number}(?!\\d)`, 'iu').test(h.reason);
    if (h && !judged && !forThis && blocks(h)) return `it continues #${n}, held by ${h.by}: ${h.reason}`.slice(0, 260); // not-policy: length of a reason
    next.push(...olderOf(n).map(older => ({ n: older, lets: [...lets, letOf(n)], way: [...way, n] })));
  }
  return null;
}
