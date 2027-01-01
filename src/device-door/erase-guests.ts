import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { ExecRequestRunner } from '../exec-requests/runner.js';
import { ExecRequestStore, type ExecRequest } from '../exec-requests/store.js';
import { guestBookFile, guestBookLock } from '../exec-requests/guest-book.js';
import { withFileLockSync } from '../storage/file-lock.js';
import { refusalCount } from './guest-refusals.js';
import { guestWaitTotals } from './guest-wait-totals.js';

interface Interval { since: string; until: string }

/** Read only completed guest days; an active or damaged day is never an unbounded deletion. */
function intervals(root: string): Interval[] {
  if (existsSync(join(root, 'device-door', 'guest-day-before.json'))) throw new Error('손님 시간이 아직 진행 중입니다. 먼저 손님 시간을 끝내 주세요.');
  const path = join(root, 'device-door', 'guest-day-intervals.json');
  if (!existsSync(path)) return [];
  const value: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (!Array.isArray(value) || value.some((v: unknown) => {
    if (!v || typeof v !== 'object') return true;
    const { since, until } = v as Partial<Interval>;
    return typeof since !== 'string' || typeof until !== 'string' || !Number.isFinite(Date.parse(since)) || !Number.isFinite(Date.parse(until)) || Date.parse(since) > Date.parse(until);
  })) throw new Error('손님 시간 기록을 읽을 수 없어 아무것도 지우지 않았습니다.');
  return value as Interval[];
}

export function guestRequests(root: string): ExecRequest[] {
  const periods = intervals(root);
  return new ExecRequestStore(root).list().filter(w => w.from === 'device' && periods.some(p => {
    const at = Date.parse(w.createdAt);
    return Number.isFinite(at) && at >= Date.parse(p.since) && at <= Date.parse(p.until);
  }));
}

type Outcome = 'done' | 'failed';
const countsPath = (root: string): string => join(root, 'device-door', 'guest-request-counts.json');

/** Only generated request identifiers and fixed outcomes survive erasure, never request content. */
function readCounts(root: string): Record<string, Outcome> {
  let raw: string;
  try { raw = readFileSync(countsPath(root), 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}; throw error; }
  const value: unknown = JSON.parse(raw);
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.entries(value).some(([id, status]) => !/^[a-f0-9-]{36}$/u.test(id) || (status !== 'done' && status !== 'failed'))) throw new Error('Guest request counts are unreadable.');
  return value as Record<string, Outcome>;
}

function writeCounts(root: string, counts: Record<string, Outcome>): void {
  const path = countsPath(root), temp = `${path}.${randomUUID()}.tmp`;
  mkdirSync(join(root, 'device-door'), { recursive: true, mode: 0o700 });
  try { writeFileSync(temp, JSON.stringify(counts), { mode: 0o600, flag: 'wx' }); renameSync(temp, path); }
  finally { rmSync(temp, { force: true }); }
}

/** Closed guest days only. Nonterminal work is not silently counted as a success. */
export function guestRequestReport(root: string): { completed: number; failed: number; refused: number | null; waitingMs: number | null; observedOutageMs: number | null } {
  return withFileLockSync(guestBookLock(root), () => guestRequestReportLocked(root), { breakDeadHolder: true, staleMs: Infinity });
}

function guestRequestReportLocked(root: string): { completed: number; failed: number; refused: number | null; waitingMs: number | null; observedOutageMs: number | null } {
  const counts = readCounts(root);
  for (const wish of guestRequests(root)) {
    if (wish.status !== 'done' && wish.status !== 'failed') throw new Error('Guest requests are still running.');
    counts[wish.id] = wish.status;
  }
  const values = Object.values(counts);
  const latest = intervals(root).at(-1);
  const times = latest ? guestWaitTotals(root, latest.since) : null;
  return { completed: values.filter(status => status === 'done').length, failed: values.filter(status => status === 'failed').length, refused: latest ? refusalCount(root, latest.since) : null, waitingMs: times?.waitingMs ?? null, observedOutageMs: times?.observedOutageMs ?? null };
}

function eraseRunArtifacts(root: string, runId: string): void {
  if (!/^[\w-]+$/u.test(runId)) throw new Error('Invalid guest run identifier; nothing was deleted for this run.');
  rmSync(join(root, 'drawings', `${runId}.svg`), { force: true });
  rmSync(join(root, 'posters', `${runId}.json`), { force: true });
  rmSync(join(root, 'toasts', `${runId}.json`), { force: true });
  const book = guestBookFile(root), temporary = `${book}.erase-tmp`;
  if (existsSync(book)) {
    const contents = readFileSync(book, 'utf8');
    const updated = contents.replace(new RegExp(`<p data-run="${runId}">[^\n]*?</p>\n?`, 'gu'), '');
    if (updated !== contents) {
      try { writeFileSync(temporary, updated, { mode: 0o600 }); renameSync(temporary, book); }
      finally { rmSync(temporary, { force: true }); }
    }
  }
}

/** The preflight is separate from mutation so one unfinished wish leaves all of them intact. */
export function eraseGuestRequests(root: string): number {
  return withFileLockSync(guestBookLock(root), () => eraseGuestRequestsLocked(root), { breakDeadHolder: true, staleMs: Infinity });
}

function eraseGuestRequestsLocked(root: string): number {
  const requests = guestRequests(root);
  if (requests.some(w => w.status !== 'done' && w.status !== 'failed' || w.seats.some(s => s.status !== 'done' && s.status !== 'failed'))) throw new Error('아직 진행 중인 손님 요청이 있어 아무것도 지우지 않았습니다.');
  if (requests.some(request => request.seats.some(seat => !/^[\w-]+$/u.test(seat.runId)))) throw new Error('Invalid guest run identifier; nothing was deleted.');
  if (requests.length) {
    const counts = readCounts(root);
    for (const request of requests) counts[request.id] = request.status as Outcome;
    // Persist before deleting; IDs deduplicate a retry after a cut between these steps.
    writeCounts(root, counts);
  }
  rmSync(`${guestBookFile(root)}.erase-tmp`, { force: true });
  const runner = new ExecRequestRunner({ root, store: new ExecRequestStore(root) });
  for (const request of requests) {
    for (const seat of request.seats) eraseRunArtifacts(root, seat.runId);
    if (!runner.forget(request.id)) throw new Error('손님 요청이 진행 중이어서 지우기를 멈췄습니다.');
  }
  return requests.length;
}
