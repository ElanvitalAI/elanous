import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { withFileLockSync } from '../../storage/file-lock.js';
import { join } from 'node:path';
import type { PrInfo } from '../land-graph.js';
import type { SmartMergeRunResult } from './body.js';
import { loadSmartMergeGraphPolicy } from './live.js';

type Event = { at: number; observed: number; pr: number; head: string; event: 'queued' | 'submitted' | 'skip' | 'attempt' | 'success' | 'mergeable' | 'clash' | 'retry';
  main?: string | null; carried?: boolean; after?: string; why?: string };
const file = (root: string) => join(root, 'land-graph', 'head-moves.jsonl');
function history(root: string): Event[] {
  if (!existsSync(file(root))) return [];
  return readFileSync(file(root), 'utf8').split('\n').filter(Boolean).flatMap(line => {
    try { return [JSON.parse(line) as Event]; } catch { return []; } // a torn append must not disable subsequent ticks
  });
}
function record(root: string, row: Event) {
  mkdirSync(join(root, 'land-graph'), { recursive: true });
  appendFileSync(file(root), JSON.stringify(row) + '\n');
}

export function eligibleMove(p: PrInfo) {
  return p.state === 'OPEN' && !p.draft && p.base === 'main' && !p.crossRepo && !!p.headRef && p.headRef !== p.base &&
    !!p.headMove && !/^fleet proposal for #\d+$/i.test(p.title.trim());
}

const terminal = (r: Event) => ['success', 'retry', 'clash', 'skip'].includes(r.event);
// A worker and a desk collector may race after runner loss. Only one terminal wins.
function end(root: string, base: Pick<Event, 'pr' | 'head' | 'observed'>, event: Event['event'], at: number, extra: Partial<Event> = {}) {
  mkdirSync(join(root, 'land-graph'), { recursive: true });
  withFileLockSync(file(root) + '.lock', () => {
    const rows = history(root).filter(r => r.pr === base.pr && r.head === base.head && r.observed === base.observed);
    if (!rows.some(terminal)) record(root, { ...rows.at(-1), ...base, ...extra, event, at });
  });
}
export function skipHeadMove(root: string, p: PrInfo, observed: number, at: number, why: string) {
  end(root, { pr: p.number, head: p.head, observed }, 'skip', at, { why });
}

// The land tick lock owns FIFO admission; a null submit leaves the durable queue untouched.
export function queueHeadMoves(root: string, prs: PrInfo[], now: number, moving: Set<number>,
  busy: (p: PrInfo) => boolean, submit: (p: PrInfo, observed: number, main?: string | null, green?: boolean) => string | null, main: string | null = null,
  green: (p: PrInfo) => boolean = () => false, priority: (p: PrInfo) => number = () => 0) { // not-policy: equal rank when no board is supplied
  const candidates = prs.filter(eligibleMove);
  if (!candidates.length && !existsSync(file(root))) return;
  const policy = loadSmartMergeGraphPolicy();
  const rows = history(root), latest = new Map(rows.map(r => [r.pr, r]));
  for (const p of prs) {
    const last = latest.get(p.number);
    if (last?.event === 'success' && last.after === p.head && p.mergeableNow && p.state === 'OPEN')
      record(root, { ...last, event: 'mergeable', at: now });
  }
  const waiting: Array<{ p: PrInfo; row: Event; green: boolean; priority: number }> = [];
  for (const p of candidates) {
    if (moving.has(p.number) || busy(p)) continue;
    moving.add(p.number);
    const last = latest.get(p.number), same = last?.head === p.head;
    if (same && last.event !== 'queued') {
      if (last.event === 'submitted' || last.event === 'attempt') {
        skipHeadMove(root, p, last.observed, now, 'reservation lost');
        continue;
      }
      const failures = rows.filter(r => r.pr === p.number && r.head === p.head && terminal(r)).length;
      const delay = Math.min(policy.headMoveBackoffMaxMin, policy.headMoveCooldownMin * 2 ** Math.min(failures - 1, 30)) * 60_000;
      if (!main || (last.event === 'skip' && last.main === main) || last.event === 'clash' || last.event === 'success' || now - last.at < delay) continue;
    }
    const row: Event = same && last.event === 'queued' ? last :
      { at: now, pr: p.number, head: p.head, observed: now, main, event: 'queued' };
    if (row !== last) { record(root, row); rows.push(row); }
    waiting.push({ p, row, green: green(p), priority: priority(p) });
  }
  waiting.sort((a, b) => Number(b.green) - Number(a.green) || a.priority - b.priority || a.row.observed - b.row.observed || rows.indexOf(a.row) - rows.indexOf(b.row));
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
    else if (!eligibleMove(p)) why = 'ineligible';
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
    const { semanticClash } = await import('./body.js');
    if (r.outcome === 'merged' && r.headBefore === p.head && r.headAfter && r.headAfter !== p.head) {
      let carried = false, why: string | undefined;
      try { carried = settle(r.headAfter); } catch (e) { why = String(e); }
      end(root, base, 'success', now(), { after: r.headAfter, carried, why });
    } else end(root, base, r.outcome === 'card' && semanticClash(r.cls) ? 'clash' : 'retry', now(), { why: r.cls ?? r.outcome });
  } catch (e) { end(root, base, 'retry', now(), { why: String(e) }); signalRepeatedRefusal(root, now()); throw e; }
}

/** SMART-MERGE-FINISHER-SEAT ②: the last N terminal head-move rows are the same refusal (an error, not a merge outcome) → one failure
 *  row to the landing owner (the inbox folds repeats into one row and counts them). 12-22: «seat … may not run land ops» 16× unseen. */
/* eslint-disable @typescript-eslint/no-require-imports */
export function signalRepeatedRefusal(root: string, at: number, signal: (line: string, evidence: string) => void = (line, evidence) => {
  const { recordFailure } = require('../../kit/failure-inbox/index.js') as typeof import('../../kit/failure-inbox/index.js');
  const { landingOwner } = require('../../org/land-authority.js') as typeof import('../../org/land-authority.js');
  recordFailure(line, { kind: 'loop', ref: 'smart-merge-head-move', by: landingOwner(), evidence }, root, at);
}): boolean {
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
    return { attemptsPerHour: count('attempt') / hours, successPerHour: success.length / hours, clashesPerHour: count('clash') / hours,
      carryRate: success.length ? success.filter(r => r.carried).length / success.length : null,
      medianMinutes: times.length ? (times[mid]! + times[Math.ceil(times.length / 2) - 1]!) / 2 : null };
  } catch { return null; }
}
