import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { cancel, CHEAP_TIMED_OUT, launchKey, submit, TERMINAL, type DeskStore, type Job, type JobKinds } from './index.js';
import type { ExecOutcome, PregateRatchet } from './live.js';
import type { CheckResult } from '../../land-graph/train/body.js';
import { changedLinesTested } from './changed-lines.js';
import { carryReceipt } from '../receipt-carry/index.js';
import { RATCHET_TIMEOUT_JS, twoHostRatchetTimeout } from './ratchet-timeout.js';

export const testJob = (kind: string) => kind === 'pregate-light' || kind === 'cheap-check' || kind === 'main-suite' || kind === 'main-hourly';

/** A measured cheap-check answers only an ordinary same-head/current-base pregate.
 * Explicit re-gates and unreadable/torn evidence always go through the normal executor. */
export function answeredByCheapCheck(store: DeskStore, kinds: JobKinds,
  job: Pick<Job, 'kind' | 'params'>, main: string): { receipt: string; why: string } | null {
  if (job.kind !== 'pregate-light' || job.params.merged === 'true' || job.params.regate || job.params.infra_retry
    || !/^[a-f0-9]{40}$/i.test(main)) return null;
  const kind = kinds.kinds.get('cheap-check');
  if (!kind || !job.params.pr || !job.params.head) return null;
  const checked = store.read(launchKey(kind, { pr: job.params.pr, head: job.params.head, main }));
  if (checked?.status !== 'done' || checked.result?.rc !== 0 || !checked.result.receiptPath) return null;
  try {
    const row = JSON.parse(readFileSync(checked.result.receiptPath, 'utf8'));
    if (row.key !== checked.key || row.attempt !== checked.attempt || row.head !== job.params.head
      || row.main !== main || row.rc !== 0 || row.verdict !== 'GREEN'
      || !Array.isArray(row.failures) || row.failures.length) return null;
    return { receipt: checked.result.receiptPath, why: `cheap-check GREEN ${checked.key} at current main ${main}` };
  } catch { return null; }
}

type Car = { pr: number; head: string; cheapJob?: string; files?: string[] | null };

export function cheapPending(store: DeskStore, key: string) {
  const job = store.read(key);
  return !!job && !TERMINAL.has(job.status);
}

export function validCheapReceipt(job: Job): boolean {
  try {
    const row = JSON.parse(readFileSync(job.result!.receiptPath!, 'utf8'));
    return row.key === job.key && row.attempt === job.attempt && row.head === job.params.head && row.main === job.params.main
      && row.rc === job.result?.rc && row.verdict === (row.rc ? 'RED' : 'GREEN')
      && Array.isArray(row.failures) && Number(row.failures.length > 0) === row.rc;
  } catch { return false; }
}

const valid = validCheapReceipt;
/** The whole answer of this check is that the head does not join its main: nothing of the change was measured. */
export const cheapConflict = (job: Job): boolean => { try { return JSON.stringify((JSON.parse(readFileSync(job.result!.receiptPath!, 'utf8')) as { failures?: unknown }).failures) === '["merge conflict"]'; } catch { return false; } };

/** The newest measured cheap-check row of this exact PR head (and exact main when given). An infra failure measures nothing and never hides an older row. */
export function headRow(jobs: readonly Job[], pr: number, /** 12 hex digits or more */ head: string, main?: string | null): Job | undefined {
  return jobs.filter(j => j.kind === 'cheap-check' && j.status === 'done'
    && j.params.pr === String(pr) && head.length >= 12 && !!j.params.head?.startsWith(head)
    && (main === undefined || (typeof main === 'string' && j.params.main === main))
    && valid(j))
    .sort((a, b) => (b.endedAt ?? b.updatedAt).localeCompare(a.endedAt ?? a.updatedAt))[0];
}
export function headVerdict(store: DeskStore, pr: number, head: string, main?: string | null): 'green' | 'red' | 'none' {
  const row = headRow(store.list('cheap-check-'), pr, head, main);
  return !row ? 'none' : row.result?.rc === 0 ? 'green' : 'red';
}

/** Compare-facing cheap-check verdict: distinguishes pending (queued/running or absent) from terminal unmeasured (failed/lost/invalid). */
export function headCompareVerdict(store: DeskStore, pr: number, head: string, main?: string | null): 'green' | 'red' | 'unmeasured' | 'none' {
  const measured = headVerdict(store, pr, head, main);
  if (measured !== 'none') return measured;
  const jobs = store.list('cheap-check-').filter(j => j.kind === 'cheap-check' && j.params.pr === String(pr) && j.params.head === head
    && (main === undefined || (typeof main === 'string' && j.params.main === main)));
  if (jobs.some(j => !TERMINAL.has(j.status))) return 'none';
  return jobs.length > 0 ? 'unmeasured' : 'none';
}

const timedOut = (j: Job): boolean => j.status === 'failed' && !!j.result?.why?.startsWith(CHEAP_TIMED_OUT);
/** CHECKS-LEAVE-A-SLOW-SERVER: where a new check of this head should not go first: a server its last checks ran out of time on, and a server where at
 *  least half of the newest six checks did (three at least). On 12-23 one server let 19 of its 25 checks run out of time, and #49524, alone in its
 *  train, went back to it twice. A preference: the desk uses such a server when no other has room. `newest` = ended jobs, newest first. */
export function slowHosts(newest: readonly Job[], own: readonly Job[], now: number, withinMs = 3 * 3_600_000): string[] {
  const seen = new Map<string, boolean[]>();
  for (const j of newest) {
    if (!j.host || !j.endedAt || (j.status !== 'done' && !timedOut(j)) || now - Date.parse(j.endedAt) > withinMs) continue;
    const last = seen.get(j.host) ?? []; seen.set(j.host, last);
    if (last.length < 6) last.push(timedOut(j));
  }
  const slow = [...seen].filter(([, last]) => { const late = last.filter(Boolean).length; return late >= 3 && late * 2 >= last.length; }).map(([host]) => host);
  return [...new Set([...slow, ...own.filter(timedOut).flatMap(j => j.host ? [j.host] : [])])].sort();
}

/** Every door that asks for a check says where it should not go: on 12-24 the desk's own question said nothing, and 44 of the 45 checks it sent to one server
 *  went there while more than half of them ran out of time. `all` = the desk's cheap-check jobs, `own` = the ones of this head. */
export function leaveSlow(all: readonly Job[], own: readonly Job[], now: number): Record<string, string> {
  const slow = slowHosts([...all].sort((a, b) => b.queuedAt.localeCompare(a.queuedAt)), own, now).join(',');
  return slow ? { avoid_hosts: slow, avoid_reason: CHEAP_TIMED_OUT } : {};
}

/** RECEIPT-CROSSES-CHECK-KINDS: what a GREEN big check of a head says: the main it ran on and the tests it ran beside the always-run ones. */
export interface BigGreen { readonly key: string; readonly main: string; readonly at: number; readonly host: string; readonly tests: readonly string[] }

// Keep main in the execution key. Only validated evidence can cross a main boundary.
export function cheapChecks(store: DeskStore, kinds: JobKinds, main: string,
  cars: readonly Car[], now: number, carry?: Pick<Parameters<typeof carryReceipt>[0], 'repo' | 'stateRoot' | 'ageBounded'> & { maxAgeMs: number; /** the GREEN big check of a head no landing check has measured */ big?: (car: Car) => BigGreen | undefined; /** when a big check of the head last said RED: a GREEN from before that carries nothing */ redAt?: (car: Car) => number; /** one PR that lands alone (READS-AFTER-LANDING) */ readsLater?: boolean; /** a GREEN younger than this carries over a ratchet main gained: the caller measures the ratchets itself */ newRatchetMs?: number; /** how long the check of a ratchet main gained may keep a car that lands alone, and how many checks may wait before it */ gained?: { waitMs: number; waitingMax: number }; /** MEASURED-BEFORE-IT-BOARDS: the check goes before the others in the line */ front?: boolean; /** false = none is asked for now, and `waiting` names no job */ mayAsk?: () => boolean }): CheckResult {
  const all = store.list('cheap-check-').filter(j => j.kind === 'cheap-check').sort((a, b) => b.queuedAt.localeCompare(a.queuedAt)), prior = carry ? all : [];
  const carriedFrom: Record<number, string> = {}, overRatchet: number[] = [];
  const notAsked: Record<string, string> = {}, bigs = new Map<number, Job>();
  const deskGreen: NonNullable<CheckResult['deskGreen']> = {};
  const jobs = cars.flatMap(car => {
    const { pr, head } = car;
    const params = { pr: String(pr), head, main, protocol: 'preland-importers-v1' };
    const ask: { kind: string; by: string; params: Record<string, string> } = { kind: 'cheap-check', by: 'land-train', params };
    const matches = prior.filter(j => j.params.pr === params.pr && j.params.head === head
      && j.key === launchKey(kinds.kinds.get(j.kind)!, j.params));
    const pending = matches.find(j => !TERMINAL.has(j.status));
    // RECEIPT-CARRY-READS: a GREEN whose tests main reached is not carried, but only those tests (and the ratchets) are run again.
    let again: string[] | undefined, gained: string[] | undefined, near = false;
    // NEW-RATCHET-ALONE (DIRECTOR 12-25 02:0x). S: main gains one always-run test. Q: every young GREEN went back for all of them, 11 minutes each: 72 were
    // measured in 26 hours and 1 was red. A: that file alone runs on the merged tree. No room for it, no answer from it or none in time: it runs after the landing.
    const small = (green: Job) => matches.filter(j => j.params.only?.startsWith('gained ') && j.queuedAt > (green.endedAt ?? '')).at(0);
    const noAnswer = (green: Job): boolean => {
      const job = small(green), g = carry?.gained;
      if (!carry?.readsLater || !g) return false;
      if (!job) return all.filter(j => j.status === 'queued' && j.params.front === '1').length >= g.waitingMax;
      return TERMINAL.has(job.status) ? job.status !== 'done' || !valid(job) : now - Date.parse(job.queuedAt) > g.waitMs;
    };
    const carries = (green: Job, ran?: readonly string[]): boolean => {
      const d = carryReceipt({ repo: carry!.repo, stateRoot: carry!.stateRoot, pr, oldHead: head, newHead: head, kind: 'cheap-check',
        readsLater: carry!.readsLater, ageBounded: carry!.ageBounded, ratchetsLater: noAnswer(green), ...(ran ? { measuredTests: ran } : {}), mainRange: { from: green.params.main!, to: main } });
      again = d.verdict === 'rerun' ? d.evidence.tests : undefined;
      near = !!again?.length && !!d.evidence.testsAlone;
      gained = again?.length === 0 && d.evidence.ratchetsAlone ? d.evidence.newRatchets : undefined;
      // 12-23 #51113: GREEN, then eight minutes at the desk for one new ratchet that takes three seconds, and main had moved again.
      if (again?.length === 0 && d.evidence.newRatchets?.length && carry!.newRatchetMs !== undefined && now - Date.parse(green.endedAt ?? '') <= carry!.newRatchetMs) { if (!overRatchet.includes(pr)) overRatchet.push(pr); return true; }
      return d.verdict === 'carry';
    };
    // GREEN-CARRY-BEFORE-PENDING (12-22): the job key holds main, so each main move queued a fresh check and a queued one returned
    // here before the carry below ever ran — 83 % of 810 checks in 24 h re-measured a head, 62 % after a GREEN on that head.
    // The newest measured row of this PR@head decides: a GREEN the receipt carries to this main answers the car, and a queued
    // re-check it makes redundant is cancelled (a running one is left to finish). A newer RED, an old head, a GREEN past its age,
    // a main range that touches the PR's paths, or an unmeasurable range all fall through to the check as before.
    const checked = matches.filter(j => j.status === 'done' && valid(j))
      .sort((a, b) => (b.endedAt ?? b.updatedAt).localeCompare(a.endedAt ?? a.updatedAt))[0];
    const big = checked ? undefined : carry?.big?.(car), at = big ? new Date(big.at).toISOString() : '';
    const bigRow: Job | undefined = big && { schema: 1, key: big.key, kind: 'cheap-check', by: 'pregate', params: { ...params, main: big.main }, status: 'done', attempt: 1, host: big.host,
      submittedAt: at, queuedAt: at, updatedAt: at, endedAt: at, result: { rc: 0 } };
    const measured = checked ?? bigRow;
    const beforeRed = (green: Job): boolean => (carry?.redAt?.(car) ?? 0) > Date.parse(green.endedAt ?? '');
    if (carry && measured?.result?.rc === 0 && measured.params.main && (big || measured.params.main !== main) && (pending?.status !== 'running' || noAnswer(measured))
      && now - Date.parse(measured.endedAt ?? '') <= carry.maxAgeMs
      && !beforeRed(measured) && carries(measured, big?.tests)) {
      if (pending?.status === 'queued') cancel(store, pending.key, now, undefined, { by: 'land-train', why: `carried: GREEN ${measured.key} on ${measured.params.main.slice(0, 12)} answers main ${main.slice(0, 12)}` });
      carriedFrom[pr] = measured.params.main; if (big) bigs.set(pr, measured);
      return measured;
    }
    if (pending) return pending.status === 'queued' && carry?.front && pending.params.front !== '1' && pending.params.main && (carry.mayAsk?.() ?? true)
      ? submit(store, kinds, { kind: 'cheap-check', by: 'land-train', params: { ...pending.params, front: '1' } }, now).job : pending;
    // A check that ran out of time answers for its own main only: on a newer main the PR is measured again, once.
    const old = matches.find(j => j.key === car.cheapJob) ?? matches.find(j => j.params.main === main) ?? matches[0];
    if (old && old.key === car.cheapJob && !(timedOut(old) && old.params.main !== main) && (old.status !== 'done' || (old.result?.rc === 1 && valid(old)))) return old;
    if (carry && !matches.some(j => j.params.main === main) && old?.params.main && old.params.main !== main && old.status === 'done'
      && now - Date.parse(old.endedAt ?? '') <= carry.maxAgeMs
      && old.result?.rc === 0 && valid(old) && old !== measured && !beforeRed(old) && carries(old)) {
      carriedFrom[pr] = old.params.main;
      return old;
    }
    // A measured one of this very main is read, not asked for.
    if (carry?.mayAsk && !matches.some(j => j.params.main === main && j.status === 'done' && valid(j)) && !carry.mayAsk()) { notAsked[pr] = ''; return []; }
    if (again) ask.params = { ...params, only: gained?.length ? ['gained', ...gained].join(' ') : [near ? 'near' : 'ratchets', ...again].join(' ') };
    if (carry?.front) ask.params = { ...ask.params, front: '1' };
    ask.params = { ...ask.params, ...leaveSlow(all, all.filter(j => j.params.pr === params.pr && j.params.head === head), now) };
    const { job } = submit(store, kinds, ask, now);
    if (job.status !== 'done' || (job.params.head === head && job.params.pr === params.pr && job.params.main === main && valid(job))) return job;
    return submit(store, kinds, { ...ask, params: { ...ask.params, regate: 'receipt-' + job.attempt } }, now).job;
  });
  if (Object.keys(notAsked).length) return { verdict: 'unmeasured', detail: 'the desk is full', waiting: notAsked };
  const pending = jobs.filter(j => !TERMINAL.has(j.status));
  if (pending.length) return { verdict: 'unmeasured', detail: pending[0]!.key + ' ' + pending[0]!.status,
    waiting: Object.fromEntries(pending.map(j => [j.params.pr, j.key])) };
  for (const job of jobs) {
    if (job.status === 'done' && job.result?.rc === 1)
      return { verdict: 'red', detail: job.result.outTail || job.key, measuredHost: job.host };
  }
  const failed = jobs.find(j => j.status !== 'done' || j.result?.rc !== 0);
  for (const job of jobs) {
    const pr = Number(job.params.pr), same = all.filter(j => j.params.pr === job.params.pr && j.params.head === job.params.head);
    const full = job.params.only?.startsWith('gained ') ? same.find(j => !j.params.only?.startsWith('gained ') && j.status === 'done' && j.result?.rc === 0 && (j.endedAt ?? '') <= job.queuedAt && valid(j)) ?? bigs.get(pr) : job;
    const gainedJob = job.params.only?.startsWith('gained ') ? job : same.find(j => j.params.only?.startsWith('gained ') && j.params.main === main && j.queuedAt > (job.endedAt ?? ''));
    if (full?.params.main) deskGreen[pr] = { main: full.params.main, job: full.key, ...(gainedJob ? { gainedJob: gainedJob.key } : {}) };
  }
  return failed ? { verdict: 'unmeasured', infra: true, detail: failed.key + ' ' + failed.status }
    : { verdict: 'green', detail: jobs.map(j => j.key).join(' '), deskGreen, greenAt: Math.min(...jobs.map(j => Date.parse(j.endedAt ?? '') || 0)), carriedFrom, ...(overRatchet.length ? { overRatchet } : {}) };
}

/** How many of the tests a PR reaches this run measured. `cut` = the far ones were left to the checks after landing. */
export type CheapSelection = { tests: number; of: number; cut: boolean; /** tests whose group was still running when the check's time for them ended */ late?: string[]; /** all tests omitted by the budget/cap */ omitted?: string[] };
const selectionOf = (v: any): CheapSelection | null => v && typeof v.cut === 'boolean' && Number.isInteger(v.tests) && Number.isInteger(v.of)
  ? { tests: v.tests, of: v.of, cut: v.cut, ...(Array.isArray(v.late) && v.late.length && v.late.every((p: unknown) => typeof p === 'string') ? { late: v.late as string[] } : {}), ...(Array.isArray(v.omitted) && v.omitted.length && v.omitted.every((p: unknown) => typeof p === 'string') ? { omitted: v.omitted as string[] } : {}) } : null;

/** PRs whose far tests were not run before landing, for the wide check after it. One row per PR head. */
export type WideCheckStatus = 'due' | 'verified' | 'confirmed' | 'red';
export type WideCheckDue = {
  pr: number; head: string; main: string; tests: number; of: number; at: string;
  late?: string[]; omitted?: string[];
  status?: WideCheckStatus; closedAt?: string; checkedMain?: string;
  failingFiles?: string[]; omittedFailingFiles?: string[];
  boardCellId?: string; prCommented?: boolean; wideJobKey?: string;
};
export const wideCheckPath = (stateRoot: string) => join(stateRoot, 'gate-desk', 'wide-check-due.jsonl');
function isWideCheckDue(value: unknown): value is WideCheckDue {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  if (!Number.isInteger(row.pr) || typeof row.head !== 'string' || !row.head || typeof row.main !== 'string' || !row.main
    || !Number.isInteger(row.tests) || !Number.isInteger(row.of) || typeof row.at !== 'string' || !row.at) return false;
  if (row.status !== undefined && row.status !== 'due' && row.status !== 'verified' && row.status !== 'confirmed' && row.status !== 'red') return false;
  for (const key of ['late', 'omitted', 'failingFiles', 'omittedFailingFiles'] as const) {
    if (row[key] !== undefined && (!Array.isArray(row[key]) || !row[key].every(item => typeof item === 'string'))) return false;
  }
  for (const key of ['closedAt', 'checkedMain', 'boardCellId', 'wideJobKey'] as const) {
    if (row[key] !== undefined && typeof row[key] !== 'string') return false;
  }
  if (row.prCommented !== undefined && typeof row.prCommented !== 'boolean') return false;
  return true;
}
export function wideCheckRecords(stateRoot: string): { ok: true; rows: WideCheckDue[] } | { ok: false; error: string } {
  const path = wideCheckPath(stateRoot), rows = new Map<string, WideCheckDue>();
  if (!existsSync(path)) return { ok: true, rows: [] };
  let raw: string;
  try { raw = readFileSync(path, 'utf8'); }
  catch (e) { return { ok: false, error: `could not read wide-check-due.jsonl: ${e instanceof Error ? e.message : String(e)}` }; }
  for (const [index, line] of raw.split('\n').entries()) {
    if (!line) continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (!isWideCheckDue(parsed)) throw new Error('invalid row');
      rows.set(`${parsed.pr} ${parsed.head}`, parsed);
    } catch {
      return { ok: false, error: `could not parse wide-check-due.jsonl line ${index + 1}` };
    }
  }
  return { ok: true, rows: [...rows.values()] };
}
export function wideCheckDue(stateRoot: string): WideCheckDue[] {
  const res = wideCheckRecords(stateRoot);
  if (!res.ok) throw Error(res.error);
  return res.rows.filter(r => !r.status || r.status === 'due');
}
/** 12-29: every row carried the names of all 11,000 tests a hub change reaches (576 KB). The file grew by 155 MB a day to 335 MB, and each cheap check read
 *  it whole. The counts say how many were left; the row names the first ones, the receipt of the check names all. */
const NAMED = 200; // not-policy: enough names to begin with, about 10 KB a row
const long = (row: WideCheckDue): boolean => (row.late?.length ?? 0) > NAMED || (row.omitted?.length ?? 0) > NAMED;
const fewNames = (row: WideCheckDue): WideCheckDue => long(row) ? { ...row, ...(row.late ? { late: row.late.slice(0, NAMED) } : {}), ...(row.omitted ? { omitted: row.omitted.slice(0, NAMED) } : {}) } : row;
function writeWideChecks(stateRoot: string, rows: readonly WideCheckDue[]): void {
  const path = wideCheckPath(stateRoot), tmp = `${path}.${randomUUID()}.tmp`;
  try { writeFileSync(tmp, rows.map(r => JSON.stringify(fewNames(r))).join('\n') + '\n'); renameSync(tmp, path); }
  finally { rmSync(tmp, { force: true }); }
}
export function noteWideCheck(store: DeskStore, stateRoot: string, job: Pick<Job, 'params'>, receipt: Record<string, unknown> | undefined, now: number): void {
  const s = selectionOf(receipt?.selection);
  if (!s?.cut) return;
  const row: WideCheckDue = fewNames({ pr: Number(job.params.pr), head: job.params.head!, main: job.params.main!, tests: s.tests, of: s.of, at: new Date(now).toISOString(), ...(s.late ? { late: s.late } : {}), ...(s.omitted ? { omitted: s.omitted } : {}) });
  store.withLock('wide-check-due', () => {
    const existing = wideCheckRecords(stateRoot);
    if (!existing.ok) throw Error(existing.error);
    if (existing.rows.some(long)) writeWideChecks(stateRoot, existing.rows);
    if (existing.rows.some(r => r.pr === row.pr && r.head === row.head)) return;
    mkdirSync(dirname(wideCheckPath(stateRoot)), { recursive: true });
    appendFileSync(wideCheckPath(stateRoot), JSON.stringify(row) + '\n');
  });
}

/** The nightly run read a main that holds these PRs: a row whose tests it measured has nothing left to ask. The row of a PR that is not in it stays,
 *  and so does one that names a test the night got no answer for, so a later night can still name the PR when that test fails. */
export function dropWideChecks(store: DeskStore, stateRoot: string, landed: ReadonlySet<number>, unanswered: ReadonlySet<string>): void {
  store.withLock('wide-check-due', () => {
    const result = wideCheckRecords(stateRoot);
    if (!result.ok) throw Error(result.error);
    const rows = result.rows, kept = rows.filter(r => (r.status && r.status !== 'due') || !landed.has(r.pr) || [...r.omitted ?? [], ...r.late ?? []].some(f => unanswered.has(f)));
    if (kept.length < rows.length) writeWideChecks(stateRoot, kept);
  });
}

/** COPIES-ARE-A-FOLLOW-UP: what a PR copied, or exports for nobody, holds no landing. One row per pair of places says it, whatever number of checks sees it. */
export interface CopyFollowUp { readonly kind: 'copy' | 'unused export'; readonly name: string; readonly here: string; readonly there?: string; readonly pr: number; readonly head: string; readonly at: string }
export const copiesFollowUpPath = (stateRoot: string) => join(stateRoot, 'land-graph', 'copies-follow-up.jsonl');
const placeless = (place: string): string => place.replace(/:\d+(?:-\d+)?$/u, '');   // the lines move with every edit, the pair does not
const pairOf = (r: Pick<CopyFollowUp, 'kind' | 'name' | 'here' | 'there'>): string => JSON.stringify([r.kind, r.name, ...[r.here, r.there ?? ''].map(placeless).sort()]);
export function noteCopies(store: DeskStore, stateRoot: string, job: Pick<Job, 'params'>, receipt: Record<string, unknown> | undefined, now: number): void {
  const qc = receipt?.copiesAndDeadCode as Partial<Extract<import('../quality/copies-and-dead-code.js').CopiesAndDeadCodeComparison, { kind: 'measured' }>> | undefined;
  if (qc?.kind !== 'measured' || !job.params.pr || !job.params.head) return;
  const by = { pr: Number(job.params.pr), head: job.params.head, at: new Date(now).toISOString() };
  const found: CopyFollowUp[] = [
    ...(qc.addedDuplicates ?? []).map(d => ({ kind: 'copy' as const, name: d.name, here: `${d.file}:${d.startLine}-${d.endLine}`, there: `${d.otherFile}:${d.otherStartLine}-${d.otherEndLine}`, ...by })),
    ...(qc.addedUnusedExports ?? []).map(u => ({ kind: 'unused export' as const, name: u.name, here: `${u.file}:${u.line}`, ...by })),
  ];
  if (!found.length) return;
  store.withLock('copies-follow-up', () => {
    const path = copiesFollowUpPath(stateRoot), known = new Set<string>();
    if (existsSync(path)) for (const line of readFileSync(path, 'utf8').split('\n')) try { if (line) known.add(pairOf(JSON.parse(line) as CopyFollowUp)); } catch { /* a torn row names no pair: it is written again */ }
    const fresh = found.filter(r => { const pair = pairOf(r); return !known.has(pair) && !!known.add(pair); });
    if (!fresh.length) return;
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, fresh.map(r => JSON.stringify(r) + '\n').join(''));
  });
}

/** A coverage repair is advisory: it is deposited after the check has finished and never changes its verdict.
 *  A 0 % of a part run (`only`: a repeat, `gained`, `near`), of a run cut by its time, or of a run that left some reached tests out is written
 *  down but asks for no repair: a test that was not run may well execute those lines. */
export function coverageRepair(job: Pick<Job, 'params'>, receipt: Record<string, unknown> | undefined,
  enqueue: (goal: string) => unknown): void {
  const c = receipt?.changedLines as { covered?: unknown; total?: unknown; percent?: unknown } | null | undefined;
  const pr = Number(job.params.pr), head = job.params.head, ran = selectionOf(receipt?.selection);
  if (job.params.only || !ran || ran.cut || ran.tests < ran.of) return;
  if (!Number.isSafeInteger(pr) || pr < 1 || !head || !/^[a-f0-9]{40}$/i.test(head)
    || !c || c.covered !== 0 || !Number.isSafeInteger(c.total) || Number(c.total) < 1 || c.percent !== 0) return;
  enqueue(`Changed-line coverage for PR #${pr} at ${head.slice(0, 12)}\nAdd tests that execute the changed code in PR #${pr} at ${head}; changed lines tested 0%. Record the new changed-line percentage. This repair does not hold landing.`);
}
export type Seen = 'pass' | 'fail' | 'skip' | 'absent';
/** One named test on main (`before`) and on main with the PR (`after`), measured by one check on one server. */
export interface RedTestProof { test: string; main: string; before: Seen; after: Seen }
const SEEN: readonly string[] = ['pass', 'fail', 'skip', 'absent'];
export const redTestProof = (v: any): RedTestProof | null => v && typeof v.test === 'string' && /^[0-9a-f]{40}$/.test(v.main) && SEEN.includes(v.before) && SEEN.includes(v.after)
  ? { test: v.test, main: v.main, before: v.before, after: v.after } : null;

/** The same tests would run out of time again on another host, so this is not an infra outcome the desk repeats. */
export const cheapUnmeasured = (reason: string): ExecOutcome => ({ rc: null, failed: true,
  why: reason === 'remote-run-timeout' ? `${CHEAP_TIMED_OUT} · not repeated with the same tests` : 'infra cheap-check ' + reason });

export function cheapResult(job: Job, rc: number, stdout: string, stderr = ''): ExecOutcome {
  const invalid = { rc: null, failed: true, why: 'infra invalid cheap-check receipt', outTail: stderr };
  try {
    const row = JSON.parse(stdout.trim().split('\n').at(-1)!);
    if (row.head !== job.params.head || row.main !== job.params.main || !Array.isArray(row.failures)
      || !row.failures.every((s: unknown) => typeof s === 'string' && s)
      || (row.timeouts !== undefined && (!Array.isArray(row.timeouts) || !row.timeouts.every((s: unknown) => typeof s === 'string' && s)))
      || rc !== Number(row.failures.length > 0 || (row.timeouts?.length ?? 0) > 0)) return invalid;
    if (!row.failures.length && row.timeouts?.length) {
      const repeated = twoHostRatchetTimeout(job, row.timeouts);
      if (repeated) return { rc: 1, outTail: repeated, receipt: { head: row.head, main: row.main, failures: [repeated], verdict: 'RED' } };
      return { rc: null, failed: true, why: `infra cheap-check unmeasured on ${job.host}: ${row.timeouts.join(', ')}` };
    }
    const unsteady: string[] = Array.isArray(row.unsteady) ? row.unsteady.filter((s: unknown): s is string => typeof s === 'string' && !!s) : [];
    const c = row.changedLines;
    const coverage = c && Number.isSafeInteger(c.covered) && Number.isSafeInteger(c.total) && c.total > 0 && c.covered >= 0 && c.covered <= c.total && c.percent === Math.round(10000 * c.covered / c.total) / 100 ? c : null;
    const qc = row.copiesAndDeadCode;
    const copiesLine = qc?.kind === 'measured' && qc.main && qc.head
      ? [`Copies and dead code: duplicates ${qc.main.duplicates}->${qc.head.duplicates}, unusedExports ${qc.main.unusedExports}->${qc.head.unusedExports}, total ${qc.main.total}->${qc.head.total}`,
        ...(Array.isArray(qc.reportLines) ? qc.reportLines : [])].join('\n')
      : qc?.kind === 'unavailable' ? `Copies and dead code: unavailable (${qc.reason})` : '';
    return { rc, outTail: [row.failures.join('\n'), coverage ? `Changed executable lines tested: ${coverage.percent}% (${coverage.covered}/${coverage.total})` : 'Changed executable lines tested: unmeasured', copiesLine].filter(Boolean).join('\n'), receipt: { head: row.head, main: row.main, failures: row.failures, verdict: rc ? 'RED' : 'GREEN',
      ...(selectionOf(row.selection) ? { selection: selectionOf(row.selection) } : {}), ...(redTestProof(row.redTest) ? { redTest: redTestProof(row.redTest) } : {}), ...(unsteady.length ? { unsteady } : {}), ...(qc ? { copiesAndDeadCode: qc } : {}), ...(row.known && typeof row.known === 'object' ? { known: row.known } : {}), changedLines: coverage } };
  } catch { return invalid; }
}

// Executed inside gate-remote's disposable checkout. Keep policy outside the candidate tree.
export function cheapScript({ head, main, only, skip_coverage, group_size, known, branch }: Job['params'], policy: PregateRatchet, probe = false, /** the test this PR's goal repairs: also run, and on main too */ redTest: string | null = null, wide = false, lane: 'gate-desk' | 'manual-tool' = 'gate-desk') {
  // Gained and near checks only run tests not covered by the prior GREEN.
  // WAITING-RED-IS-ASKED: a `known` check runs the files of tests that were red on main elsewhere, and answers for each test by name.
  const gained = /^(?:gained|near|known) /.test(only ?? '');
  const skipCoverage = skip_coverage === '1', groupSize = Math.max(1, Math.min(8, Math.floor(Number(group_size) || 8)));
  return 'const {head,main,only,gained,policy,probe,redTest,skipCoverage,groupSize,wide,lane,known,branch}=' + JSON.stringify({ branch: branch ?? '', known: known ? JSON.parse(known) : null, head, main, only: only?.split(' ').slice(1), gained, policy: gained ? { ...policy, tests: [] } : policy, probe, redTest: gained ? null : redTest, skipCoverage, groupSize, wide, lane }) + ';\n' + RATCHET_TIMEOUT_JS + '\nprocess.env.ELANOUS_HEAVY_WORK_LANE = lane;\nconst changedLinesTested = ' + changedLinesTested.toString() + ';\n' + String.raw`
const {createHash} = require('node:crypto');
const {existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, writeSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {dirname, join, relative, resolve} = require('node:path');
const {pathToFileURL} = require('node:url');
const began = Date.now();
const step = name => writeSync(2, '__CHEAP_STEP__ ' + name + '\n');
let workItem = '', selection, proof, slow = new Map(), timeouts = [], unsteady = []; // slow = test that only ran out of its own time → what it said
const knownFiles = new Set((known ?? []).map(n => n.split(' > ')[0])); let knownSaid = null;
const seen = new Map(), redFile = redTest?.split(' > ')[0]; // seen = every test case of the last run of its file
let coverageIncomplete = false, measuredCoverage, copiesAndDeadCode = null;
const coverageReports = [], measuredFiles = new Set(); let changedDiff = '';
const run = argv => {
  const r = Bun.spawnSync(argv, {env: {...process.env, NO_COLOR:'1', ELANOUS_GATE_BASE_SHA:main, ...(workItem ? {ELANOUS_REVIEW_WORK_ITEM:workItem} : {})}});
  if (r.signalCode || r.exitedDueToTimeout) throw Error('interrupted measurement');
  return {rc:r.exitCode, out:r.stdout.toString(), err:r.stderr.toString()};
};
// The same, ended after ms: then null, and nothing it started stays behind. A test of a terminal starts whole programs.
const runFor = async (argv, ms) => {
  const p = Bun.spawn(argv, {env: {...process.env, NO_COLOR:'1', ELANOUS_GATE_BASE_SHA:main, ...(workItem ? {ELANOUS_REVIEW_WORK_ITEM:workItem} : {})}, stdout:'pipe', stderr:'pipe'});
  const out = new Response(p.stdout).text(), err = new Response(p.stderr).text();
  let timer;
  const late = await Promise.race([p.exited.then(() => false), ...(ms === Infinity ? [] : [new Promise(done => { timer = setTimeout(() => done(true), ms); })])]);
  clearTimeout(timer);
  if (late) {
    const rows = run(['ps','-axo','pid=,ppid=']).out.trim().split('\n').map(l => l.trim().split(/\s+/).map(Number)), tree = [p.pid];
    for (let i = 0; i < tree.length; i++) for (const [pid, parent] of rows) if (parent === tree[i]) tree.push(pid);
    for (const pid of tree) try { process.kill(pid, 'SIGKILL'); } catch {}
    await p.exited;
    return null;
  }
  if (p.signalCode) throw Error('interrupted measurement');
  return {rc:p.exitCode, out:await out, err:await err};
};
const git = (...args) => {
  const r = run(['git', ...args]);
  if (r.rc) throw Error(r.err);
  return r.out.trim();
};
function report(failures) {
  writeSync(1, JSON.stringify({head,main,failures,selection,redTest:proof,timeouts,changedLines: measuredCoverage === undefined ? (coverageIncomplete ? null : changedLinesTested(changedDiff, coverageReports)) : measuredCoverage,...(copiesAndDeadCode ? {copiesAndDeadCode} : {}),...(unsteady.length ? {unsteady} : {}),...(knownSaid ? {known:knownSaid} : {})}) + '\n');
  process.exit(Number(failures.length + timeouts.length > 0));
}
if (probe) report([]);
if (git('rev-parse','HEAD') !== head || git('rev-parse','origin/main') !== main) throw Error('stale checkout');
git('update-ref','refs/elanous/preland/main',main);
git('checkout','-q','--detach',main);
const merge = run(['git','-c','user.name=gate','-c','user.email=gate@invalid','merge','--no-commit','--no-ff',head]);
if (merge.rc) {
  if (git('ls-files','-u')) report(['merge conflict']);
  throw Error(merge.err);
}
const changed = git('diff','--cached','--name-only','--diff-filter=ACMRD','-z',main).split('\0').filter(Boolean);
// This checkout is detached, so rules-contract cannot read the branch. As in the pregate, the PR's one review record names the work item.
// Of several, the one of the PR's own branch does: a branch that took others in carries their records too. Else the test stays
// without a name and reports the unreviewed rule itself.
const records = changed.filter(p => existsSync(p)).map(p => /^\.rules\/reviews\/(.+)\.md$/.exec(p)).filter(Boolean);
try { const names = records.map(r => decodeURIComponent(r[1])); workItem = names.length === 1 ? names[0] : names.find(n => n === branch) ?? ''; } catch {}
const tests = new Set(changed.filter(p => /\.(test|spec)\.[cm]?[jt]sx?$/.test(p)));
for (const path of changed) {
  const sibling = path.replace(/\.[cm]?[jt]sx?$/, '.test.ts');
  if (sibling !== path && existsSync(sibling)) tests.add(sibling);
}
// Reverse import closure includes cross-folder tests, re-exports and literal dynamic imports.
// A read fault is an unmeasured job, never a GREEN receipt.
const tracked = git('ls-files','-z').split('\0').filter(Boolean);
const trackedSet = new Set(tracked.concat(changed));
const reverse = new Map();
for (const path of tracked.filter(p => /\.[cm]?[jt]sx?$/.test(p) && existsSync(p))) {
  const loader = /x$/.test(path) ? 'tsx' : 'ts';
  const text = readFileSync(path, 'utf8').replace(/^#![^\n]*(?:\n|$)/, '');
  let imports;
  try { imports = new Bun.Transpiler({loader}).scanImports(text); }
  catch (error) {
    // ONE-BROKEN-FILE-STOPS-NO-CHECK: 12-23 one file main could not parse left every PR without an answer for two hours. The PR that brings it is
    // RED; for any other PR it has no readable imports.
    if (changed.includes(path)) report([path + ' does not parse']);
    continue;
  }
  for (const imp of imports) {
    let target;
    try { target = relative(process.cwd(), Bun.resolveSync(imp.path, dirname(resolve(path)))); }
    catch (error) {
      if (!imp.path.startsWith('.')) continue;
      // Preserve deleted-source edges. A selected importing test will measure the missing module.
      const raw = relative(process.cwd(), resolve(dirname(path), imp.path));
      const stem = raw.replace(/\.[cm]?[jt]sx?$/, '');
      target = [raw, ...['.ts','.tsx','.js','.jsx','.mts','.cts','/index.ts','/index.js'].map(ext => stem + ext)]
        .find(candidate => trackedSet.has(candidate));
      if (!target) continue;
    }
    if (!trackedSet.has(target)) continue;
    const readers = reverse.get(target) || new Set();
    readers.add(path); reverse.set(target, readers);
  }
}
if (only) { tests.clear(); for (const p of only) tests.add(p); }
if (redFile && existsSync(redFile)) tests.add(redFile);
// Nearest first: a file half the repository imports reaches thousands of tests, which no run finishes. The time budget below ends the list.
const affected = new Set(changed), reached = new Set(tests), nearest = [];
let layer = only ? [] : [...changed];
while (layer.length) {
  const next = [];
  for (const path of layer) for (const reader of reverse.get(path) || []) if (!affected.has(reader)) { affected.add(reader); next.push(reader); }
  const found = next.filter(p => /\.(test|spec)\.[cm]?[jt]sx?$/.test(p) && !reached.has(p));
  for (const p of found) reached.add(p);
  nearest.push(...found);
  layer = next;
}
if (!only) selection = {tests: tests.size + nearest.length, of: reached.size, cut: false};
for (const pattern of policy.tests) {
  const matches = [...new Bun.Glob(pattern).scanSync('.')];
  // The list can be newer than this pinned main: only a ratchet the candidate removed is RED. receipt-carry re-checks once main has it.
  if (!matches.length && git('ls-tree','-r','--name-only','-z',main).split('\0').some(p => new Bun.Glob(pattern).match(p))) report(['Missing ratchet ' + pattern]);
  for (const path of matches) tests.add(path);
}
changedDiff = git('diff','--cached','--no-ext-diff','--no-prefix','--unified=0',main,'--',...changed);
// Ratchets inspect committed diffs as well as files. Materialize only in this clone.
git('-c','user.name=gate','-c','user.email=gate@invalid','commit','--allow-empty','-qm','cheap-check');
const merged = git('rev-parse','HEAD');
/** The failures of these files, or null when ms ended first. */
async function measure(paths, ms, beside = false) {
  const files = paths.filter(p => existsSync(p)).map(p => './'+p);
  if (paths.includes(redFile)) seen.clear();
  for (const p of paths) if (knownFiles.has(p)) for (const name of [...seen.keys()]) if (name.startsWith(p + ' > ')) seen.delete(name); // the last run counts
  const failed = [];
  if (files.length) {
    // The console mixes the tests' own output with bun's: a test that prints a «(fail)» line or runs bun itself was counted as a failure
    // of this run, and the whole check read as unmeasured. bun's report file holds this run's results only.
    const reportFile = join(tmpdir(), 'cheap-check-' + crypto.randomUUID() + '.xml');
    let r, xml = '';
    try {
      const argv = ['bun','test','--timeout',String(policy.perTestTimeoutSec * 1000),'--reporter=junit','--reporter-outfile='+reportFile,...files];
      r = ms === undefined ? run(argv) : await runFor(argv, ms);
      if (!r) { coverageIncomplete = true; return null; }
      if (existsSync(reportFile)) xml = readFileSync(reportFile, 'utf8');
    } finally { rmSync(reportFile, {force:true}); }
    const log = r.err + '\n' + r.out;
    const text = s => s.replace(/&(?:#(\d+)|(amp|lt|gt|quot|apos));/g, (_, n, e) => n ? String.fromCodePoint(Number(n)) : {amp:'&',lt:'<',gt:'>',quot:'"',apos:"'"}[e]);
    const attr = (tag, name) => text(tag.match(new RegExp('(?:^|\\s)' + name + '="([^"]*)"'))?.[1] ?? '');
    const loaded = new Set([...xml.matchAll(/<testsuite\s([^>]*)>/g)].map(m => attr(m[1], 'file')));
    // Bun 1.5 gives an error outside any test a row of its own, 1.4 gives it none: both must read the same here.
    const cases = [...xml.matchAll(/<testcase\s([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)], outside = m => attr(m[1], 'name') === '(unhandled error)' && !attr(m[1], 'line');
    const ran = new Set(cases.filter(m => !outside(m)).map(m => attr(m[1], 'file'))), stray = cases.filter(outside).map(m => attr(m[1], 'file'));
    for (const file of stray) ran.has(file) ? failed.push(file + ' > error outside any test') : loaded.delete(file);
    const strayed = failed.length;
    for (const [, tag, body = ''] of cases.filter(m => !outside(m) && (attr(m[1], 'file') === redFile || knownFiles.has(attr(m[1], 'file'))))) {
      const name = [attr(tag, 'file'), ...attr(tag, 'classname').split(' > ').reverse(), attr(tag, 'name')].filter(Boolean).join(' > ');
      const now = /<(?:failure|error)\b/.test(body) ? 'fail' : /<skipped\b/.test(body) ? 'skip' : 'pass';
      if (seen.get(name) !== 'fail') seen.set(name, now === 'pass' && seen.get(name) === 'skip' ? 'skip' : now); // one name used twice is only as good as its worst
    }
    for (const [, tag, body = ''] of cases.filter(m => !outside(m)))
      if (/<(?:failure|error)\b/.test(body)) // bun writes the describe names inner first
        failed.push([attr(tag, 'file'), ...attr(tag, 'classname').split(' > ').reverse(), attr(tag, 'name')].filter(Boolean).join(' > '));
    const counted = Number(xml.match(/<testsuites\s[^>]*?\bfailures="(\d+)"/)?.[1]);
    // A file that does not load has no row in the report; it is a failure of that file, on both sides of the comparison.
    // bun closes its error stream with one block: «N pass» after an empty line, then every count up to «Ran». A test's own lines stay above it.
    const summary = r.err.slice(0, Math.max(0, r.err.lastIndexOf('\nRan '))).match(/(?:^|\n) *\d+ pass((?:\n[^\n]+)*)$/);
    const errors = /^ *[1-9]\d* errors?$/m.test(summary?.[1] ?? '');
    const unloaded = errors ? files.map(p => p.slice(2)).filter(p => !loaded.has(p)) : [];
    if (counted !== failed.length - strayed + stray.length || !summary || errors && !unloaded.length && !strayed || r.rc !== Number(failed.length + unloaded.length > 0))
      throw Error('incomplete test measurement: rc ' + r.rc + ', ' + failed.length + ' failures read, tail: ' + log.trim().split('\n').slice(-6).join(' | ').slice(-400));
    failed.push(...unloaded.map(p => p + ' > did not load'));
    for (const file of files) measuredFiles.add(file);
    const ratchetFailures = failed.filter(f => policy.tests.some(p => new Bun.Glob(p).match(f.split(' > ')[0])));
    if (!beside) for (const said of ratchetTestTimeoutEvidence(log, ratchetFailures, xml)) slow.set(said.slice(0, said.lastIndexOf(' (')), said);
  }
  return failed;
}
function isolation() {
  if (gained) return [];
  const iso = run(['bun','scripts/ci-isolation-hardcode-gate.ts']);
  const violations = [...iso.err.matchAll(/^  (.+: \d+ → \d+ )\(\+/gm)].map(m => 'isolation ' + m[1]);
  if (iso.rc !== Number(violations.length > 0) || !(iso.err+iso.out).includes('[isolation-gate] ' + (iso.rc?'FAIL':'PASS')))
    throw Error('incomplete isolation measurement');
  return violations;
}
// SYSTEM-CHECK-READS-PUBLIC-COPY: a published file that imports one the public copy leaves out breaks the release build. The hand line and the
// light pregate asked this and this check did not, so it said GREEN for #51065 (12-23). The gate itself compares with main, so what it names is new.
function publicImports() {
  const gate = 'scripts/ci-public-export-import-gate.ts';
  if (!existsSync(gate) || !readFileSync(gate, 'utf8').includes('--new-since'))
    return run(['git','grep','-q','-e','--new-since',main,'--',gate]).rc ? [] : [gate + ' lost its --new-since check'];
  const r = run(['bun',gate,'--new-since',main]);
  const added = [...r.err.matchAll(/^Public tree import check: new (.+)$/gm)].map(m => 'public-import ' + m[1]);
  if (r.rc !== Number(added.length > 0)) throw Error('incomplete public import measurement: ' + (r.err + r.out).slice(-400));
  return added;
}
step('public-imports');
const published = gained ? [] : publicImports();
// CHEAP-CHECK-ENDS-IN-TIME: the fixed rules and the PR's own tests always run. The tests that import a changed file follow, nearest first,
// in small groups, and no new group starts after the policy's budget: what ran is a measured answer, the rest is written down as cut.
// 12-24: groups of terminal tests take minutes, and one that began just before the budget ended had no end. Then every file with a failure runs
// again on main. #53200 passed the desk's limit twice that way and answered nothing. So the time a failure needs on main is set aside as it
// appears, and a group still running at affectedEndSec less that time is stopped and its files are named. They are not measured: never passed.
const fixed = [...tests].filter(p => existsSync(p)), began1 = Date.now();
// Keep each unbounded measurement (including the main recheck) in a fresh Bun process.
// Every group still uses the same failure/summary validation; an interrupted group cannot pass.
async function measureGroups(paths) {
  const failed = [], alone = [], waiting = paths.slice();
  // CHECKS-SIDE-BY-SIDE: each file in a fresh process, policy.atOnce of them at a time. One after the other these files (68 rules and the PR's
  // own) took 11 to 12.5 of the desk's 15 minutes on five checks that then ended without an answer (12-29). A failure beside others is not an answer yet:
  // that file runs again alone, as every file did before, and only that run counts. The next try after too much memory (groupSize 1) runs one at a time.
  const lanes = groupSize === 1 ? 1 : Math.max(1, policy.atOnce ?? 1);
  if (lanes === 1) { for (const path of waiting) failed.push(...await measure([path])); return failed; }
  await Promise.all(Array.from({length: lanes}, async () => {
    for (let path; (path = waiting.shift()) !== undefined;) {
      if (path === redFile) { alone.push(path); continue; } // its cases are kept for the proof: one clean run
      try { if ((await measure([path], Infinity, true)).length) alone.push(path); }
      catch { alone.push(path); }
    }
  }));
  for (const path of alone) failed.push(...await measure([path]));
  return failed;
}
step('fixed');
const failedTests = await measureGroups(fixed);
if (known) {
  const flat = s => s.trim().replace(/\s+/g, ' '), answers = new Map([...seen].map(([name, said]) => [flat(name), said])), broken = f => failedTests.includes(f + ' > did not load') || failedTests.includes(f + ' > error outside any test');
  knownSaid = Object.fromEntries(known.map(name => [name, answers.get(flat(name)) ?? (broken(name.split(' > ')[0]) ? 'fail' : 'absent')]));
  coverageIncomplete = true;
  report([]);
}
// The second run on main is one file after the other, so its share is counted as if the first had been too.
let onMain = 2 * (Date.now() - began1) * (groupSize === 1 ? 1 : Math.max(1, policy.atOnce ?? 1)) * new Set(failedTests.map(f => f.split(' > ')[0])).size / Math.max(1, fixed.length);
const spent = () => Date.now() - began + onMain;
const queue = nearest.filter(p => !tests.has(p)), late = [];
step('affected');
while (queue.length && !(spent() > (policy.affectedBudgetSec ?? Infinity) * 1000)) {
  const group = queue.splice(0, groupSize), t0 = Date.now();
  const failed = await measure(group, policy.affectedEndSec === undefined ? undefined : Math.max(1, policy.affectedEndSec * 1000 - spent()));
  if (!failed) { late.push(...group); continue; }
  failedTests.push(...failed);
  if (failed.length) onMain += 2 * (Date.now() - t0);
}
if (queue.length || late.length) selection = {tests: selection.tests - queue.length - late.length, of: selection.of, cut: true, late: [...late, ...queue], omitted: [...queue, ...late]};
if (queue.length || late.length || skipCoverage) coverageIncomplete = true;
// Coverage is an advisory second run: an instrumented failure or timeout cannot change the check's result.
if (!coverageIncomplete && measuredFiles.size) {
  step('coverage');
  const dir = join(tmpdir(), 'cheap-coverage-' + crypto.randomUUID());
  try {
    const files = [...measuredFiles], end = Date.now() + 15000;
    for (const file of files) {
      const remaining = end - Date.now();
      if (remaining <= 0) { coverageIncomplete = true; break; }
      const r = await runFor(['bun','test','--coverage','--coverage-reporter=lcov','--coverage-dir',dir,file], remaining);
      if (!r || r.rc !== 0) { coverageIncomplete = true; break; }
      const lcov = join(dir, 'lcov.info');
      // A test with no instrumented sources need not produce an lcov file.
      if (existsSync(lcov)) { coverageReports.push(readFileSync(lcov, 'utf8')); rmSync(lcov); }
    }
  } catch { coverageIncomplete = true; /* unavailable coverage is unmeasured, never a gate failure */ }
  finally { rmSync(dir, {recursive:true, force:true}); }
}
measuredCoverage = coverageIncomplete ? null : changedLinesTested(changedDiff, coverageReports);
if (!gained && existsSync(resolve('src/kit/quality/copies-and-dead-code.ts'))) {
  step('copies');
  try {
    const mod = await import(pathToFileURL(resolve('src/kit/quality/copies-and-dead-code.ts')).href);
    const qc = mod.compareCopiesAndDeadCode(process.cwd(), { baseRef: main });
    if (qc.kind === 'unavailable') {
      copiesAndDeadCode = { kind: 'unavailable', reason: qc.reason };
      published.push('Copies and dead code check unavailable: ' + qc.reason);
    } else {
      copiesAndDeadCode = { kind: 'measured', main: qc.main, head: qc.head, addedDuplicates: qc.addedDuplicates, addedUnusedExports: qc.addedUnusedExports, totalIncreased: qc.totalIncreased, ok: qc.ok, reportLines: qc.reportLines, unparsedOnMain: qc.unparsedOnMain };
      // COPIES-ARE-A-FOLLOW-UP: a copied block or an unused export is no fault a person meets. The receipt names it, the landing goes on.
    }
  } catch (e) {
    const reason = e && e.message ? e.message : String(e);
    copiesAndDeadCode = { kind: 'unavailable', reason };
    published.push('Copies and dead code check unavailable: ' + reason);
  }
}
step('isolation');
const candidate = failedTests.concat(isolation());
const after = seen.get(redTest) ?? 'absent';
if (!candidate.length && after !== 'pass') { if (redTest) proof = {test:redTest,main,before:'absent',after}; report(published); }
step('baseline');
git('checkout','-q','--detach',main);
// Baseline coverage must not be mixed with the candidate.
coverageReports.length = 0; coverageIncomplete = true;
if (redTest) {
  // The other side of the proof: the same test on main, on this server. A run that cannot be read is no red.
  try { await measure([redFile]); proof = {test:redTest,main,before:seen.get(redTest) ?? 'absent',after}; } catch {}
  if (!candidate.length) report(published);
}
// Only the files with a failure are run again on main: a failure that main has too is not the PR's.
// One that only ran out of time on main says nothing about a real failure here, and one that ran out of time only here is measured on another server.
// While main is red, concurrent and repeated checks share one measured answer per (main, target) via an atomic file lock.
const slowHere = slow; slow = new Map();
const baseCacheRoot = process.env.ELANOUS_CHEAP_BASELINE_CACHE || join(process.env.XDG_CACHE_HOME || join(process.env.HOME || tmpdir(), '.cache'), 'elanous', 'cheap-baseline');
const baseCacheDir = /^[a-f0-9]{7,64}$/i.test(main) && process.env.ELANOUS_CHEAP_BASELINE_CACHE !== '0' ? join(baseCacheRoot, main + '-' + policy.perTestTimeoutSec) : null;
const readCached = path => {
  try {
    const v = JSON.parse(readFileSync(path, 'utf8'));
    return v && v.v === 1 && Array.isArray(v.failures) && Array.isArray(v.slow) ? v : null;
  } catch { return null; }
};
const cachedMain = async (key, fn) => {
  if (!baseCacheDir) return fn();
  const file = join(baseCacheDir, createHash('sha256').update(key).digest('hex') + '.json');
  const hit = readCached(file);
  if (hit) return hit;
  const lock = file + '.lock', pidFile = join(lock, 'pid');
  for (;;) {
    try { mkdirSync(baseCacheDir, { recursive: true }); } catch { return fn(); }
    let locked = false;
    try { mkdirSync(lock); locked = true; } catch (e) {
      if (e?.code !== 'EEXIST') return fn();
      const waitedHit = readCached(file);
      if (waitedHit) return waitedHit;
      let stale = false;
      try {
        const pid = Number(readFileSync(pidFile, 'utf8').trim());
        if (Number.isInteger(pid) && pid > 0) { try { process.kill(pid, 0); } catch (ke) { if (ke?.code === 'ESRCH') stale = true; } }
        if (!stale && Date.now() - statSync(lock).mtimeMs > (policy.timeoutSec || 600) * 1000) stale = true;
      } catch {}
      if (stale) try { rmSync(lock, { recursive: true, force: true }); continue; } catch {}
      await new Promise(r => setTimeout(r, 50));
      continue;
    }
    if (locked) {
      try {
        try { writeFileSync(pidFile, String(process.pid)); } catch {}
        const again = readCached(file);
        if (again) return again;
        const val = await fn();
        try {
          const tmp = file + '.' + process.pid + '.tmp';
          writeFileSync(tmp, JSON.stringify(val));
          renameSync(tmp, file);
        } catch {}
        return val;
      } finally {
        try { rmSync(lock, { recursive: true, force: true }); } catch {}
      }
    }
  }
};
const baseline = [];
for (const file of new Set(failedTests.map(f => f.slice(0, f.indexOf(' > '))))) {
  const row = await cachedMain('file:' + file, async () => {
    const before = new Map(slow);
    const failures = await measure([file]);
    const slowAdded = [...slow].filter(([k]) => !before.has(k));
    return { v: 1, failures, slow: slowAdded };
  });
  baseline.push(...row.failures);
  for (const [k, v] of row.slow) slow.set(k, v);
}
if (!gained) {
  const isoRow = await cachedMain('isolation', () => ({ v: 1, failures: isolation(), slow: [] }));
  baseline.push(...isoRow.failures);
}
const own = published.concat(candidate.filter(name => {
  if (slow.has(name) && !slowHere.has(name)) return true;
  const i = baseline.indexOf(name);
  if (i < 0) return true;
  baseline.splice(i,1);
  return false;
}));
if (own.every(name => slowHere.has(name))) { timeouts = own.map(name => slowHere.get(name)); report([]); }
// RED-RUNS-TWICE (12-25): of the seven reds of one night four passed twice when the same tree ran again (#55223 #55252 #55524 #55625), and each PR went back
// for a repair of nothing. So the files of a new red run once more on the merged tree. Red again = the PR's. Passed = the test is unsteady: named, not red.
// The always-run rules, the red test of a repair and what no test file says are not asked again.
const fileOf = name => name.split(' > ')[0], rule = p => policy.tests.some(t => new Bun.Glob(t).match(p));
const askAgain = [...new Set(own.filter(n => n.includes(' > ')).map(fileOf))].filter(p => p !== redFile && !rule(p));
if (askAgain.length) try {
  step('unsteady');
  git('checkout','-q','--detach','-f',merged);
  const again = await measureGroups(askAgain), broken = f => again.some(a => a === f + ' > did not load' || a === f + ' > error outside any test');
  unsteady = own.filter(n => askAgain.includes(fileOf(n)) && existsSync(fileOf(n)) && !again.includes(n) && !broken(fileOf(n)));
} catch { unsteady = []; }
report(own.filter(name => !unsteady.includes(name)));
`;
}
