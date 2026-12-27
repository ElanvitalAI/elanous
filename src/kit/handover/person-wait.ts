// PERSON-WAIT-FREES-SEAT — persisted human-input wait and exactly-once resume across restarts.
// Observe = one file per waiting work in PersonWaitStore · judge = status ('waiting' | 'answered' | 'resumed') + turn ·
// recover = an empty/broken answer is refused, a failed start keeps 'answered' and frees its place, a restart resumes once.
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import type { SavedWork } from './index.js';

type May<T> = T | Promise<T>;

export type PersonWaitStatus = 'waiting' | 'answered' | 'resumed';

export interface PersonWaitRecord {
  readonly work: string;
  readonly question: string;
  readonly turn: number;
  readonly at: number;
  readonly saved: SavedWork | null;
  readonly status: PersonWaitStatus;
  readonly answer?: string;
  readonly answeredAt?: number;
  readonly resumedTurn?: number;
  readonly resumedAt?: number;
}

export interface PersonWaitStore {
  read(work: string): PersonWaitRecord | null;
  write(row: PersonWaitRecord): void;
}

const NAME = /^[\w-][\w.-]{0,159}$/u;
const SHA = /^[0-9a-f]{40}$/u;
const STATUSES = new Set<PersonWaitStatus>(['waiting', 'answered', 'resumed']);

const validSaved = (r: SavedWork | null | undefined, work: string): r is SavedWork =>
  !!r && r.work === work && NAME.test(work) && SHA.test(r.base) && SHA.test(r.head) && Number.isSafeInteger(r.turn) && r.turn >= 0 && Number.isFinite(r.at);

const validRecord = (r: PersonWaitRecord | null | undefined, work: string): r is PersonWaitRecord =>
  !!r && r.work === work && NAME.test(work) && typeof r.question === 'string' && r.question.trim().length > 0 &&
  Number.isSafeInteger(r.turn) && r.turn >= 0 && Number.isFinite(r.at) && STATUSES.has(r.status) &&
  (r.saved === null || validSaved(r.saved, work)) &&
  (r.status === 'waiting' || (typeof r.answer === 'string' && r.answer.trim().length > 0));

/** One small atomic file per waiting piece of work. Corrupt or partial JSON reads as null. */
export function personWaitFolderStore(dir: string): PersonWaitStore {
  const at = (work: string): string => {
    if (!NAME.test(work)) throw new Error('handover: this name cannot be a file');
    return join(dir, `${work}.json`);
  };
  return {
    read: work => {
      try {
        const parsed = JSON.parse(readFileSync(at(work), 'utf8')) as PersonWaitRecord;
        return validRecord(parsed, work) ? parsed : null;
      } catch {
        return null;
      }
    },
    write: row => {
      const file = at(row.work);
      mkdirSync(dir, { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(row), { mode: 0o600 });
      renameSync(tmp, file);
    },
  };
}

function alive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
}

function withWorkLock<T>(lockDir: string | undefined, work: string, fn: () => May<T>): Promise<T> {
  if (!lockDir) return Promise.resolve(fn());
  mkdirSync(lockDir, { recursive: true });
  const file = join(lockDir, `${work}.lock`);
  let acquired = false;
  for (let i = 0; i < 2; i++) {
    try {
      const fd = openSync(file, 'wx');
      writeSync(fd, String(process.pid));
      closeSync(fd);
      acquired = true;
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      let pid = 0;
      try { pid = Number(readFileSync(file, 'utf8')); } catch { /* ended */ }
      if (pid > 0 && alive(pid)) throw new Error(`handover: ${work} is busy with pid ${pid}`);
      rmSync(file, { force: true });
    }
  }
  if (!acquired) throw new Error(`handover: could not lock ${work}`);
  return Promise.resolve(fn()).finally(() => { rmSync(file, { force: true }); });
}

export interface EnterPersonWaitInput {
  readonly work: string;
  readonly question: string;
  readonly turn: number;
  readonly at: number;
  readonly saved: SavedWork | null;
}

/** Persist the waiting state and release the caller's body/seat/paid-server resources. */
export async function enterPersonWait(
  store: PersonWaitStore,
  input: EnterPersonWaitInput,
  release?: { readonly letGo?: () => May<void> },
): Promise<{ readonly ok: true; readonly record: PersonWaitRecord } | { readonly ok: false; readonly no: string }> {
  if (!NAME.test(input.work)) return { ok: false, no: 'invalid work name' };
  if (typeof input.question !== 'string' || !input.question.trim()) return { ok: false, no: 'a person wait needs a question' };
  if (!Number.isSafeInteger(input.turn) || input.turn < 0 || !Number.isFinite(input.at)) return { ok: false, no: 'invalid turn or timestamp' };
  if (input.saved !== null && !validSaved(input.saved, input.work)) return { ok: false, no: 'saved work is malformed' };

  const was = store.read(input.work);
  if (was) {
    if (was.status === 'waiting' && was.turn >= input.turn) return { ok: false, no: `turn ${was.turn} is already waiting for a person` };
    if (was.status === 'answered' && was.turn >= input.turn) return { ok: false, no: `turn ${was.turn} already has an answer` };
    if (was.status === 'resumed' && was.turn > input.turn) return { ok: false, no: `turn ${was.turn} already resumed` };
  }

  const record: PersonWaitRecord = {
    work: input.work,
    question: input.question.trim(),
    turn: input.turn,
    at: input.at,
    saved: input.saved,
    status: 'waiting',
  };
  store.write(record);
  await release?.letGo?.();
  return { ok: true, record };
}

/** Record a person's answer once. Empty answers and duplicate deliveries are refused without losing state. */
export function answerPersonWait(
  store: PersonWaitStore,
  work: string,
  answer: string,
  at: number,
): { readonly ok: true; readonly record: PersonWaitRecord } | { readonly ok: false; readonly already?: 'answered' | 'resumed'; readonly no: string } {
  if (!NAME.test(work)) return { ok: false, no: 'invalid work name' };
  if (typeof answer !== 'string' || !answer.trim()) return { ok: false, no: 'an empty answer cannot resume a waiting job' };
  if (!Number.isFinite(at)) return { ok: false, no: 'invalid answer timestamp' };

  const row = store.read(work);
  if (!row) return { ok: false, no: 'no waiting job for this work' };
  if (row.status === 'resumed') return { ok: false, already: 'resumed', no: 'this wait already resumed' };
  if (row.status === 'answered') return { ok: false, already: 'answered', no: 'this wait already has an answer' };

  const updated: PersonWaitRecord = {
    ...row,
    status: 'answered',
    answer: answer.trim(),
    answeredAt: at,
  };
  store.write(updated);
  return { ok: true, record: updated };
}

export interface ResumePersonWaitPorts<P = unknown> {
  readonly now: () => number;
  readonly place: (saved: SavedWork | null, work: string, answer: string) => May<P | null>;
  readonly own: (work: string, turn: number) => May<number | null>;
  readonly start: (place: P, saved: SavedWork | null, turn: number, answer: string, work: string) => May<true | string>;
  readonly letGo?: (place: P, work: string) => May<void>;
  readonly lockDir?: string;
}

export type ResumePersonWaitResult =
  | { readonly ok: true; readonly resumed: true; readonly turn: number; readonly from: string | null; readonly answer: string }
  | { readonly ok: false; readonly already?: boolean; readonly waits?: boolean; readonly why: string };

/** Resume an answered job from its saved place, at most once across restarts and concurrent processes. */
export async function resumePersonWait<P>(
  store: PersonWaitStore,
  work: string,
  ports: ResumePersonWaitPorts<P>,
): Promise<ResumePersonWaitResult> {
  if (!NAME.test(work)) return { ok: false, why: 'invalid work name' };
  try {
    return await withWorkLock(ports.lockDir, work, async () => {
      const row = store.read(work);
      if (!row) return { ok: false, why: 'no waiting job for this work' };
      if (row.status === 'waiting') return { ok: false, waits: true, why: 'still waiting for a person' };
      if (row.status === 'resumed') return { ok: false, already: true, why: 'this wait already resumed' };
      if (!row.answer || !row.answer.trim()) return { ok: false, why: 'missing answer text' };

      const place = await ports.place(row.saved, work, row.answer);
      if (place === null) return { ok: false, waits: true, why: 'no place is free' };

      const turn = await ports.own(work, row.turn);
      if (turn === null || turn <= row.turn) {
        try { await ports.letGo?.(place, work); } catch { /* best-effort release */ }
        return { ok: false, already: true, why: 'another run has it' };
      }

      let started: true | string;
      try {
        started = await ports.start(place, row.saved, turn, row.answer, work);
      } catch (e) {
        // Unknown whether the body started: mark resumed and keep the place so a second body never starts.
        store.write({ ...row, status: 'resumed', resumedTurn: turn, resumedAt: ports.now() });
        return { ok: false, why: `it is not known whether the resumed body started: ${String(e).slice(0, 200)}` };
      }

      if (started !== true) {
        try { await ports.letGo?.(place, work); } catch { /* best-effort release */ }
        return { ok: false, waits: true, why: `the resumed body did not start: ${started.slice(0, 200)}` };
      }

      store.write({ ...row, status: 'resumed', resumedTurn: turn, resumedAt: ports.now() });
      return { ok: true, resumed: true, turn, from: row.saved?.head ?? null, answer: row.answer };
    });
  } catch (e) {
    const why = String(e).slice(0, 200);
    const busy = why.includes('is busy with pid') || why.includes('could not lock');
    return { ok: false, ...(busy ? { already: true } : { waits: true }), why };
  }
}
