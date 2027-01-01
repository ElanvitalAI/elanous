// SAME-CAUSE-THREE-TIMES — what earlier tries at one pull request did, and when the same way has been walked often enough.
//
// S: in 24 hours (12-28 18:00Z to 12-29 18:05Z) 41 pull requests were red three or more times in a row with the same failing names.
// C: every new body read how the last one ended and nothing about the ones before it, so it made the same change again. Nobody counted by cause.
// Q: what does the next body read about all tries, and when does it go another way?
// A: the gate's own receipts are the record: one line per head, newest first. The same failing names on `anotherWayAt` heads in a row send the next
//    body to the cause first, the one after it to a smaller cut. A way counts once a body was really given it and the same cause is still red;
//    after `personAfterWays` of them the goal goes to a person with these lines. Any number of older reds only says that a way is due.
// A receipt that names nothing (a server fault, or its logs are gone) is no try: it neither counts nor breaks the row.
// 세 얼굴: 관측 = the `same-cause-way` event and the card / 판단 근거 = fleet-conductor.yaml placement.same_cause / 수복과 인계 = the other way, then a person
import { createHash } from 'node:crypto';
import type { GoalOutcome } from './execution-yield.js';

export interface SameCausePolicy { readonly anotherWayAt: number; readonly personAfterWays: number; readonly textMax: number }
/** One head whose gate was red: what failed there and not on main. No names = its logs do not say. */
export interface RedHead { readonly head: string; readonly at: number; readonly names: readonly string[];
  /** the names among them that the pull request's own files cause (pregate-red.ts ownNames) · absent = not known, none taken as own */
  readonly own?: readonly string[];
  /** the files in which main could not be merged: no failure of the pull request's own, so it neither counts as the same cause nor breaks a row */ readonly conflicts?: readonly string[];
  /** the subjects of the commits since the red head before it, newest first · absent = not known */ readonly did?: readonly string[] }
export interface PrReds { /** newest first, one per head */ readonly reds: readonly RedHead[]; /** the newest one is the pull request's present head */ readonly present: boolean }
export type Way = 'cause-first' | 'smaller-cut';
/** The ways that bodies of one goal were given for one cause, oldest first. `head` = the red head each started from. */
export interface WaysGiven { readonly cause: string; readonly given: readonly { readonly way: Way; readonly head: string; readonly batch: string }[] }
type Ended = { readonly at: string; readonly finishedAt?: string; readonly outcomes?: readonly Pick<GoalOutcome, 'goal' | 'cause' | 'reason' | 'bodyLastLine'>[] };

/** A line number moves with every edit; the error does not. */
const causeOf = (r: RedHead): string => [...new Set(r.names.map(n => n.replace(/\(\d+,\d+\)/gu, '')))].sort().join('\n');

/** How many heads in a row, the present one last, were red for exactly the same names. */
export function sameCause(p: PrReds): { readonly times: number; readonly names: readonly string[]; /** the same text for the same failure */ readonly cause: string } {
  const told = p.reds.filter(r => r.names.length);
  if (!p.present || !told.length || told[0] !== p.reds[0]) return { times: 0, names: [], cause: '' };
  const cause = causeOf(told[0]!), other = told.findIndex(r => causeOf(r) !== cause);
  return { times: other < 0 ? told.length : other, names: told[0]!.names, cause: createHash('sha256').update(cause).digest('hex').slice(0, 16) };
}

/** The ways that were taken to their end: given for this cause, and since then a newer head is red for it or the body found nothing to change.
 *  A body that was lost, or never started, leaves its way open: the next one is given the same. */
export function waysTaken(row: WaysGiven | undefined, now: { readonly cause: string; readonly head: string }, changedNothing: (batch: string) => boolean): WaysGiven['given'] {
  return row?.cause === now.cause ? row.given.filter(x => x.head !== now.head || changedNothing(x.batch)) : [];
}

export function wayFor(times: number, taken: number, p: SameCausePolicy): 'on' | Way | 'person' {
  return times < p.anotherWayAt ? 'on' : taken >= p.personAfterWays ? 'person' : taken === 0 ? 'cause-first' : 'smaller-cut';
}

/** Newest first by the pull request's own order: `known` = the heads git knows, newest first. A head git does not know keeps its place by the time of
 *  its receipt, and the present head is the newest whatever either says: a receipt of an old head may arrive late. */
export function inHeadOrder(reds: readonly RedHead[], known: readonly string[], present: string | undefined): RedHead[] {
  const rank = new Map(known.map((h, i) => [h, i])), sorted = reds.filter(r => rank.has(r.head)).sort((a, b) => rank.get(a.head)! - rank.get(b.head)!);
  const all = reds.map(r => rank.has(r.head) ? sorted.shift()! : r);
  return [...all.filter(r => r.head === present), ...all.filter(r => r.head !== present)];
}

const short = (text: string, max: number): string => { const t = text.replace(/\s+/gu, ' ').trim(); return t.length > max ? `${t.slice(0, max - 1)}…` : t; };
const LINE_MAX = 260, NAME_MAX = 90;   // not-policy: one readable line; the whole text has its own limit
/** The line that hands a commit over names no change; the head is on the line already. */
const SHIPPED = /^\s*(?:CAPSULE_SHIP|CHILD_RESULT|Shipped to PR)\b/u;
/** One line per head, newest first: what the body did, what that changed in the number of failures, and what is red. Whole lines only. */
export function triesText(goal: string, p: PrReds, batches: Iterable<Ended>, max: number): string {
  if (!p.reds.length) return '';
  const ends = [...batches].flatMap(b => (b.outcomes ?? []).filter(o => o.goal === goal).map(o => ({ at: Date.parse(b.finishedAt ?? b.at), why: [o.bodyLastLine, o.reason, o.cause].find(x => x && !SHIPPED.test(x)) ?? '' }))).sort((a, b) => b.at - a.at);
  const lines = p.reds.map((r, i) => {
    const before = p.reds.slice(i + 1).find(x => x.names.length), older = p.reds[i + 1]?.at ?? -Infinity;
    const body = older === -Infinity ? undefined : ends.find(e => e.at <= r.at && e.at > older);
    const n = r.names.length, change = !n ? r.conflicts?.length ? `conflict with main in ${short(r.conflicts.join(', '), NAME_MAX)}` : 'its logs do not say what failed'
      : !before ? `${n} failing` : causeOf(r) === causeOf(before) ? `${n} failing, the same as before` : before.names.length === n ? `${n} failing, not the same as before` : `${before.names.length} failing became ${n}`;
    return short(`- ${r.head.slice(0, 12)}: ${change}${n ? ` (${short(r.names[0]!, NAME_MAX)}${n > 1 ? ` and ${n - 1} more` : ''})` : ''}${r.did ? ` · what it changed: ${r.did.length ? short(r.did.join('; '), NAME_MAX) : 'only main was merged'}` : ''}${body?.why ? ` · the body before it: ${body.why}` : ''}`, LINE_MAX);
  });
  const none = ends.filter(e => e.at > p.reds[0]!.at);
  if (none.length) lines.unshift(short(`- no new head since: ${none.length} more ${none.length === 1 ? 'body' : 'bodies'} ended · the last one: ${none[0]!.why || 'said nothing'}`, LINE_MAX));
  let out = '';
  for (const l of lines) { if (out.length + l.length + 1 > max) break; out += `${out ? '\n' : ''}${l}`; }
  return out;
}

/** What the next body is asked to do differently. */
export function wayText(way: ReturnType<typeof wayFor>, times: number): string {
  if (way === 'cause-first') return `The same failure stood on ${times} heads in a row, so the way taken so far does not end it. Do not make that change again. First find the cause: run the failing check, read what it compares, and write one line «cause: …» with the file and line. Only then change something else than the tries above changed.`;
  if (way === 'smaller-cut') return `The same failure stood on ${times} heads in a row, also after a body was asked for the cause. Take one failing name only, the first below. Make it pass by itself, push that, and leave the others. If it cannot pass without loosening a check, change nothing and say in your last line what stands in the way.`;
  return '';
}
