import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { withFileLockSync } from '../../storage/file-lock.js';
import { join } from 'node:path';
import type { PrInfo } from '../land-graph.js';
import type { SmartMergeRunResult } from './body.js';
import { loadSmartMergeGraphPolicy } from './live.js';
import { fleetRepairs } from '../../worker/assign.js';

type Event = { at: number; observed: number; pr: number; head: string; event: 'queued' | 'submitted' | 'skip' | 'attempt' | 'success' | 'mergeable' | 'clash' | 'retry' | 'returned';
  stamp?: string; revived?: boolean; main?: string | null; carried?: boolean; after?: string; why?: string; rejection?: 'brain-key-unavailable'; cell?: string; /** turns in which the repair could not be started, and what a person has to look at after the last one */ handoffTries?: number; needsPerson?: string;
  /** who solved it: the device by itself, or a brain */ how?: 'alone' | 'brain'; /** the refusal in full, where `why` is its class */ said?: string };
const file = (root: string) => join(root, 'land-graph', 'head-moves.jsonl');
export function history(root: string): Event[] {
  if (!existsSync(file(root))) return [];
  return readFileSync(file(root), 'utf8').split('\n').filter(Boolean).flatMap(line => {
    try { return [JSON.parse(line) as Event]; } catch { return []; } // a torn append must not disable subsequent ticks
  });
}
// Hash the installed solver, not the checkout being merged. Ignore tests and keep paths in the digest.
const solverStamp = (() => {
  let cached: string | undefined;
  return (): string => {
    if (cached) return cached;
    const hash = createHash('sha256');
    for (const dir of [import.meta.dir, join(import.meta.dir, '../../kit/smart-merge')]) {
      for (const name of readdirSync(dir).sort()) {
        if (!/\.(?:ts|js|yaml)$/u.test(name) || /\.test\./u.test(name)) continue;
        hash.update(`${dir.endsWith('kit/smart-merge') ? 'kit' : 'land'}/${name}\0`);
        hash.update(readFileSync(join(dir, name)));
      }
    }
    return cached = hash.digest('hex').slice(0, 12);
  };
})();
function record(root: string, row: Event) {
  mkdirSync(join(root, 'land-graph'), { recursive: true });
  appendFileSync(file(root), JSON.stringify({ ...row, stamp: solverStamp() }) + '\n');
}
/** How the try ended. A second turn over the same job writes an attempt after it, so the last row is not the end. */
export const endOf = (root: string, p: Pick<PrInfo, 'number' | 'head'>, observed: number): Event | undefined =>
  history(root).filter(r => r.pr === p.number && r.head === p.head && r.observed === observed && terminal(r)).at(-1);
/** Name the handoff on the head row without changing its terminal outcome. */
export function linkHeadMoveCell(root: string, row: Event, cell: string, at: number): void {
  if (row.cell !== cell) record(root, { ...row, at, cell });
}

/** `green` = this head has a green receipt. A proposal of the fleet is first its harvest's work (a draft, then its way to main); one that is ready, stands on main
 *  and is green clashes like every other pull request (1 January: #66016 was passed over in each landing round and nobody merged main into it). */
export function eligibleMove(p: PrInfo, allowDraft = false, green = false) {
  return p.state === 'OPEN' && (allowDraft || !p.draft) && p.base === 'main' && !p.crossRepo && !!p.headRef && p.headRef !== p.base &&
    !!p.headMove && (!/^fleet proposal for #\d+$/i.test(p.title.trim()) || (green && !p.draft));
}

/** CLASH-LIMIT-IS-NOT-A-TRY: a try in which a brain was away because its plan stood at its limit says nothing about the clash (12-26: the first plan was at its
 *  cap for a day, and heads were given up after three such tries). It waits like every refusal, and it does not count toward giving up. */
export const lostToLimit = (r: Pick<Event, 'why' | 'said'>): boolean => /payer-at-cap|account-banned|at its (?:usage )?(?:cap|limit)|nobody else could check it/u.test(`${r.why ?? ''} ${r.said ?? ''}`);
const GIVEN_UP = 'given up after ';
/** GIVEN-UP-CLASH-ASKED-ONCE. A head given up before comes back with every new version of the solver, because the new version may solve it. It had three
 *  tries each time: in the four days to 12-31 the first of them solved 27 of 481, the second and third together 11 of 566, and 219 of the last 376
 *  tries were such heads. So the new version is asked once. A new head was solved in 43 % of its first tries, 11 % of the second and 5 % of the third: it
 *  gets two answers. A try in which nobody judged the clash (no server measured it, a machine error) is no answer; it counts toward the turns in all. */
const NO_ANSWER = /^(?:not measured|checks-unmeasured|Error\b)/u;
const terminal = (r: Event) => ['success', 'retry', 'clash', 'skip', 'returned'].includes(r.event);
// A worker and a desk collector may race after runner loss. Only one terminal wins.
function end(root: string, base: Pick<Event, 'pr' | 'head' | 'observed'>, event: Event['event'], at: number, extra: Partial<Event> = {}) {
  mkdirSync(join(root, 'land-graph'), { recursive: true });
  withFileLockSync(file(root) + '.lock', () => {
    const rows = history(root).filter(r => r.pr === base.pr && r.head === base.head && r.observed === base.observed);
    if (!rows.some(terminal)) record(root, { ...rows.at(-1), ...base, ...extra, event, at });
  });
}
export function rejectHeadMove(root: string, p: PrInfo, observed: number, at: number) {
  end(root, { pr: p.number, head: p.head, observed }, 'retry', at, { rejection: 'brain-key-unavailable', why: 'Brain key unavailable' });
}

export function skipHeadMove(root: string, p: PrInfo, observed: number, at: number, why: string) {
  end(root, { pr: p.number, head: p.head, observed }, 'skip', at, { why });
}

export function returnHeadMove(root: string, p: PrInfo, observed: number, at: number) {
  end(root, { pr: p.number, head: p.head, observed }, 'returned', at);
}

export function notMeasuredHeadMove(root: string, p: PrInfo, observed: number, at: number) {
  end(root, { pr: p.number, head: p.head, observed }, 'retry', at, { why: 'not measured on two servers' });
}

/** How many of the line are read before the places are given: a few more than are free, so that a green one among them goes first. */
const NEAR_MIN = 12, NEAR_PER_PLACE = 3; // not-policy: a reading window, the capacity itself is head_move_running_max

// The land tick lock owns FIFO admission; a null submit leaves the durable queue untouched.
export function queueHeadMoves(root: string, prs: PrInfo[], now: number, moving: Set<number>,
  busy: (p: PrInfo) => boolean, submit: (p: PrInfo, observed: number, main?: string | null, green?: boolean) => string | null, main: string | null = null,
  green: (p: PrInfo) => boolean = () => false, priority: (p: PrInfo) => number = () => 0, // not-policy: equal rank when no board is supplied
  /** places free now · given, only that many are looked for, in order of rank: the two questions below read git for each one (CLASH-SHORT-TURN) */ free = Infinity, rank: (p: PrInfo) => number = () => 0, allowDraft = false) {
  const candidates = prs.filter(p => eligibleMove(p, allowDraft) || (eligibleMove(p, allowDraft, true) && green(p)));
  if (!candidates.length && !existsSync(file(root))) return;
  const policy = loadSmartMergeGraphPolicy(), repairing = fleetRepairs(root, now);   // a fleet repair pushes to the same branch: one at a time
  const rows = history(root), latest = new Map(rows.map(r => [r.pr, r]));
  for (const p of prs) {
    const last = latest.get(p.number);
    if (last?.event === 'success' && last.after === p.head && p.mergeableNow && p.state === 'OPEN')
      record(root, { ...last, event: 'mergeable', at: now });
  }
  if (free <= 0) return; // a full line stays as it is: the walk below cost ten minutes a turn on 12-25 and handed out nothing
  const waiting: Array<{ p: PrInfo; row: Event; green: boolean; priority: number; revived: boolean }> = [];
  const near = free === Infinity ? Infinity : Math.max(NEAR_MIN, NEAR_PER_PLACE * free);
  const isRevived = (p: PrInfo): boolean => {
    const r = latest.get(p.number);
    return !!r && r.head === p.head && (!!r.revived || (r.event === 'clash' && !!r.why?.startsWith(GIVEN_UP) && r.stamp !== solverStamp()));
  };
  const line = free === Infinity ? candidates : candidates.map(p => ({ p, revived: isRevived(p), rank: rank(p), priority: priority(p), since: latest.get(p.number)?.head === p.head ? latest.get(p.number)!.observed : now }))
    .sort((a, b) => Number(a.revived) - Number(b.revived) || a.rank - b.rank || a.priority - b.priority || a.since - b.since).map(x => x.p);
  for (const p of line) {
    if (waiting.length >= near) break;
    if (moving.has(p.number) || repairing.has(p.number)) continue;
    const last = latest.get(p.number), same = last?.head === p.head;
    const spent = !same ? [] : rows.filter(r => r.pr === p.number && r.head === p.head && r.stamp === solverStamp() && r.event === 'retry' && !r.rejection && !lostToLimit(r));
    const noMore = spent.length >= policy.headMoveTurnsMax || spent.filter(r => !NO_ANSWER.test(r.why ?? '')).length >= (last?.revived ? 1 : policy.headMoveTriesMax);
    // given up although a limit took one of its tries: it comes back into the line
    const back = same && last.event === 'clash' && !!last.why?.startsWith(GIVEN_UP) && !noMore && (last.stamp !== solverStamp() || rows.some(r => r.pr === p.number && r.head === p.head && r.stamp === solverStamp() && r.event === 'retry' && lostToLimit(r)));
    const over = same && !back && (last.event === 'clash' || last.event === 'success' || (last.event === 'skip' && last.main === main));
    if (over && free !== Infinity) continue; // the short clock asks nothing of it; the land tick still marks it as this line's own, below
    if (busy(p)) continue;
    moving.add(p.number);
    if (same && last.event !== 'queued') {
      if (last.event === 'submitted' || last.event === 'attempt') {
        skipHeadMove(root, p, last.observed, now, 'reservation lost');
        continue;
      }
      const failures = rows.filter(r => r.pr === p.number && r.head === p.head && terminal(r)).length;
      const delay = Math.min(policy.headMoveBackoffMaxMin, policy.headMoveCooldownMin * 2 ** Math.min(failures - 1, 30)) * 60_000;
      // the same head refused this often is not solved by asking again: the row ends its turn here, and the repair lane's own row on this
      // head makes the one repair cell. A new head starts over.
      if (last.event === 'retry' && noMore) {
        record(root, { ...last, event: 'clash', at: now, why: `${GIVEN_UP}${spent.length} ${spent.length === 1 ? 'try' : 'tries'}: ${last.why ?? '?'}`.slice(0, 300) });
        continue;
      }
      if (!main || over || (!last.rejection && last.event !== 'returned' && now - last.at < delay)) continue;
    }
    const row: Event = same && last.event === 'queued' ? last :
      { at: now, pr: p.number, head: p.head, observed: now, main, event: 'queued', ...(back || (same && isRevived(p)) ? { revived: true } : {}) };
    if (row !== last) { record(root, row); rows.push(row); }
    waiting.push({ p, row, green: green(p), priority: priority(p), revived: !!row.revived });
  }
  waiting.sort((a, b) => Number(a.revived) - Number(b.revived) || rank(a.p) - rank(b.p) || Number(b.green) - Number(a.green) || a.priority - b.priority || a.row.observed - b.row.observed || rows.indexOf(a.row) - rows.indexOf(b.row));
  for (const { p, row, green: hasGreen } of waiting) {
    try {
      if (!submit(p, row.observed, main, hasGreen)) break;
      record(root, { ...row, main, at: now, event: 'submitted' });
    } catch (e) {
      skipHeadMove(root, p, row.observed, now, `submit failed: ${e}`);
      throw e;
    }
  }
}

/** The finish-batch head-move entry: exactly one named PR read, and every early exit is observable. */
export async function runHeadMoveJob(root: string, want: PrInfo, observed: number, now: () => number,
  readPr: (pr: number) => Promise<PrInfo | null>, veto: (p: PrInfo) => boolean,
  run: (p: PrInfo) => Promise<void>) {
  if (history(root).some(r => r.pr === want.number && r.head === want.head && r.observed === observed && terminal(r))) return;
  let why = 'worker ended without outcome';
  try {
    const p = await readPr(want.number);
    if (!p) why = 'PR gone or unreadable';
    else if (p.head !== want.head || p.headRef !== want.headRef) why = 'head moved';
    else if (!eligibleMove(p, want.draft, true)) why = 'ineligible'; // the line chose it: a proposal is there only with its green receipt
    else if (veto(p)) why = 'vetoed';
    else await run(p);
  } catch (e) { why = `worker failed: ${e}`; throw e; }
  finally { skipHeadMove(root, want, observed, now(), why); }
}

export async function executeHeadMove(root: string, p: PrInfo, observed: number, now: () => number,
  run: () => Promise<SmartMergeRunResult>, settle: (after: string) => boolean) {
  const base = { pr: p.number, head: p.head, observed };
  record(root, { ...history(root).reverse().find(r => r.pr === p.number && r.head === p.head && r.observed === observed), ...base, at: now(), event: 'attempt' });
  try {
    const r = await run();
    const { semanticClash, BRANCH_RED, SIDES_CLASH } = await import('./body.js');
    if (r.outcome === 'merged' && r.headBefore === p.head && r.headAfter && r.headAfter !== p.head) {
      let carried = false, why: string | undefined;
      try { carried = settle(r.headAfter); } catch (e) { why = String(e); }
      const said = (r.resolutions ?? []).flatMap(x => x.refused ?? []).join(' · ').slice(0, 1200);
      end(root, base, 'success', now(), { after: r.headAfter, carried, why, how: r.resolutions?.some(x => x.type === 'llm') ? 'brain' : 'alone', ...(said ? { said } : {}) });
    // a branch red by itself is not asked again on this head: its repair makes a new one
    } else end(root, base, (r.outcome === 'card' && semanticClash(r.cls)) || r.cls === BRANCH_RED || r.cls === SIDES_CLASH ? 'clash' : 'retry', now(), { why: r.cls ?? r.outcome, ...(r.detail ? { said: r.cls === SIDES_CLASH ? r.detail : r.detail.slice(0, 1200) } : {}) }); // not-policy: the words of three brains on a file or two
  } catch (e) { end(root, base, 'retry', now(), { why: String(e) }); signalRepeatedRefusal(root, now()); throw e; }
}

/* eslint-disable @typescript-eslint/no-require-imports */
/** One line in the failure inbox of the landing owner. */
function toLandingOwner(root: string, at: number): (line: string, evidence: string) => void {
  return (line, evidence) => {
    const { recordFailure } = require('../../kit/failure-inbox/index.js') as typeof import('../../kit/failure-inbox/index.js');
    const { landingOwner } = require('../../org/land-authority.js') as typeof import('../../org/land-authority.js');
    recordFailure(line, { kind: 'loop', ref: 'smart-merge-head-move', by: landingOwner(), evidence }, root, at);
  };
}

/** The repair of a removed-line clash could not be started. True after the third turn: the reason stands on the row, one alarm line goes to the landing
 *  owner, and the job may leave the desk. Before that the next turn tries again. */
export function handoffFailed(root: string, p: PrInfo, observed: number, why: string, at: number, signal: (line: string, evidence: string) => void = toLandingOwner(root, at)): boolean {
  const row = endOf(root, p, observed);
  if (!row) return true; // no row to keep it on: nothing to try again for
  const handoffTries = (row.handoffTries ?? 0) + 1, over = handoffTries >= loadSmartMergeGraphPolicy().headMoveTurnsMax;
  record(root, { ...row, at, handoffTries, ...(over ? { needsPerson: why.slice(0, 300) } : {}) }); // not-policy: length of a reason
  if (over && !row.needsPerson) try { signal(`#${p.number} needs a person: its removed-line repair could not be started`, `${p.head.slice(0, 12)} · ${why.slice(0, 200)}`); } catch { /* observation only */ } // not-policy: length of a reason
  return over;
}

/** SMART-MERGE-FINISHER-SEAT ②: the last N terminal head-move rows are the same refusal (an error, not a merge outcome) → one failure
 *  row to the landing owner (the inbox folds repeats into one row and counts them). 12-22: «seat … may not run land ops» 16× unseen. */
export function signalRepeatedRefusal(root: string, at: number, signal: (line: string, evidence: string) => void = toLandingOwner(root, at)): boolean {
  const n = loadSmartMergeGraphPolicy().headMoveSameRefusalSignal;
  const last = history(root).filter(terminal).slice(-n);   // every end state, skip included — a skip breaks a run of refusals
  const why = last[0]?.why;
  if (last.length < n || !why || !/^Error:/.test(why) || last.some(r => r.event !== 'retry' || r.why !== why)) return false;
  try { signal(`Smart merge refused ${n}× in a row: ${why.slice(0, 160)}`, last.map(r => `#${r.pr}@${r.head.slice(0, 12)}`).join(' ')); } catch { /* observation only */ }
  return true;
}

export function headMoveKpi(root: string, now: number, hours: number) {
  try {
    const rows = history(root).filter(r => r.at <= now && r.at >= now - hours * 3_600_000);
    const count = (event: Event['event']) => rows.filter(r => r.event === event).length;
    const success = rows.filter(r => r.event === 'success');
    const times = rows.filter(r => r.event === 'mergeable').map(r => (r.at - r.observed) / 60_000).sort((a, b) => a - b);
    const mid = Math.floor(times.length / 2);
    return { attemptsPerHour: count('attempt') / hours, successPerHour: success.length / hours, /* the handoff to a repair is written on the row of the same end */ clashesPerHour: new Set(rows.filter(r => r.event === 'clash').map(r => `${r.pr}@${r.head}@${r.observed}`)).size / hours,
      carryRate: success.length ? success.filter(r => r.carried).length / success.length : null,
      medianMinutes: times.length ? (times[mid]! + times[Math.ceil(times.length / 2) - 1]!) / 2 : null };
  } catch { return null; }
}
