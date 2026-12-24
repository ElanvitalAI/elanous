// The tick owns the finisher book. The worker returns only the entries it changed,
// so settling older pregates in the tick cannot be overwritten by the worker.
import { readFinisherConcurrency } from './finisher-knob.js';
import { skipHeadMove } from './smart-merge/head-move.js';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { gitAt } from '../git-fs/smart-run.js';
import { policiesDir, withOpsValues } from '../kit/ops-values/reader.js';
import { collect, submit, TERMINAL, isInfraOutcome, type DeskStore, type Job, type JobKinds } from '../kit/gate-desk/index.js';
import { jobKey, runFinisher, type FinishBook, type FinishCand, type FinishDeps, type FinishOutcome } from './finisher.js';

export const FINISHER_KIND = 'land-finisher';
export const FINISHER_BY = 'land-graph-finisher';
export const HEAD_MOVE_BY = 'land-graph-head-move';

export interface FinisherReceipt {
  readonly jobs: FinishBook['jobs'];
  readonly outcomes: FinishOutcome[];
}

export interface FinisherCompletion {
  readonly key: string;
  readonly receipt?: FinisherReceipt;
  readonly why?: string;
}

/** Finisher batches and remote head moves have separate requester budgets. */
export interface FinisherDesk {
  headMoves?(): readonly number[];
  submitHeadMove?(pr: FinishCand['pr'], observed: number, main?: string | null, green?: boolean): string | null;
  collectHeadMoves?(): readonly Job[];
  ackHeadMove?(job: Job): void;
  open(): readonly number[];
  submit(candidates: readonly FinishCand[]): string;
  collect(apply: (result: FinisherCompletion) => void): void;
}

export function finisherCandidates(job: Job): FinishCand[] {
  return JSON.parse(job.params.candidates ?? '[]') as FinishCand[];
}

export function finisherDesk(store: DeskStore, kinds: JobKinds, now: () => number = Date.now, stateRoot?: string, repo?: string): FinisherDesk {
  const room = () => store.open().filter(j => j.by === FINISHER_BY && j.kind === FINISHER_KIND && !TERMINAL.has(j.status)).length < readFinisherConcurrency(stateRoot);
  const moves = () => { const marks = store.collected(HEAD_MOVE_BY); return store.list().filter(j => j.by === HEAD_MOVE_BY && (!TERMINAL.has(j.status) || marks[j.key] !== j.attempt)); };
  const infraDue = (j: Job) => isInfraOutcome(j) && kinds.kinds.get(j.kind)?.infraRequeue === true && (j.infraAttempts ?? 0) < (kinds.desk.infraRequeueMax ?? 0) && now() - Date.parse(j.endedAt ?? j.updatedAt) <= (kinds.desk.infraRequeueWindowMin ?? 0) * 60_000; // not-policy: unit conversion; wait for the desk's bounded retry
  const moveRoom = () => {
    const path = join(policiesDir(), 'smart-merge-graph.yaml');
    const doc = withOpsValues('smart-merge-graph.yaml', parse(readFileSync(path, 'utf8')), stateRoot ? { stateRoot } : {}) as { head_move_running_max: number };
    return Number.isSafeInteger(doc.head_move_running_max) && doc.head_move_running_max > 0 && moves().length < doc.head_move_running_max; // not-policy: zero disables admission
  };
  return {
    headMoves: () => [...moves(), ...store.open().filter(j => j.by === FINISHER_BY && j.kind === FINISHER_KIND && j.params.observed && !TERMINAL.has(j.status))]
      .flatMap(j => finisherCandidates(j).map(c => c.pr.number)),
    submitHeadMove: (pr, observed, main, green) => {
      if (!repo || !main || !moveRoom()) return null;
      const snapshot = gitAt(repo)(['rev-parse', '--verify', 'HEAD']).stdout.trim();
      if (!/^[0-9a-f]{40}$/u.test(snapshot)) return null;
      return submit(store, kinds, { kind: 'offload-run', by: HEAD_MOVE_BY, params: {
        repo, snapshot, cwd: '.', cmd: JSON.stringify(['bun', 'src/land-graph/smart-merge/head-move-remote.ts', JSON.stringify({ pr, main, green: !!green })]),
        env: '{}', nonce: randomUUID(), pinned_main: main, pinned_head: pr.head, head_move: '1', observed: String(observed), green: green ? '1' : '',
        candidates: JSON.stringify([{ pr, kind: 'refresh' }]),
      } }, now()).job.key;
    },
    collectHeadMoves: () => moves().filter(j => TERMINAL.has(j.status) && !infraDue(j)), // Wait for the desk's own infra retry before collecting its terminal result.
    ackHeadMove: job => store.withLock(`collect-${HEAD_MOVE_BY}`, () => store.setCollected(HEAD_MOVE_BY, { ...store.collected(HEAD_MOVE_BY), [job.key]: job.attempt })),
    open: () => store.open().filter(j => !j.params.observed)
      .filter(j => j.by === FINISHER_BY && j.kind === FINISHER_KIND && !TERMINAL.has(j.status))
      .flatMap(j => finisherCandidates(j).map(c => c.pr.number)),
    submit: candidates => {
      if (!room()) throw Error('Finisher concurrency cap reached');
      return submit(store, kinds, {
      kind: FINISHER_KIND, by: FINISHER_BY,
      params: { batch: randomUUID(), candidates: JSON.stringify(candidates) },
    }, now()).job.key; },
    collect(apply) {
      collect(store, FINISHER_BY, jobs => {
        for (const job of jobs) {
          if (job.kind !== FINISHER_KIND) continue;
          if (job.params.observed && stateRoot) {
            skipHeadMove(stateRoot, finisherCandidates(job)[0]!.pr, Number(job.params.observed), now(), job.result?.why ?? `desk ${job.status}`);
            apply({ key: job.key, receipt: { jobs: {}, outcomes: [] } });
            continue;
          }
          if (job.status === 'done' && job.result?.rc === 0 && job.result.receiptPath) {
            const receipt = readFinisherReceipt(job);
            if (receipt) { apply({ key: job.key, receipt }); continue; }
          }
          apply({ key: job.key, why: job.result?.why ?? `missing receipt (${job.status})` });
        }
      });
    },
  };
}

function readFinisherReceipt(job: Job): FinisherReceipt | null {
  try {
    const doc = JSON.parse(readFileSync(job.result!.receiptPath!, 'utf8')) as { key: string; attempt: number; result: FinisherReceipt };
    if (doc.key === job.key && doc.attempt === job.attempt && doc.result?.jobs && Array.isArray(doc.result.outcomes)) return doc.result;
  } catch { /* The tick retries work whose receipt could not be recovered. */ }
  return null;
}

export const finishCandidateKey = (c: FinishCand): string =>
  jobKey(c.pr.number, c.pr.head, c.kind) + (c.rawMissing && c.kind === 'pregate' ? ':raw-recovery' : '');

export function executeFinisherBatch(book: FinishBook, candidates: FinishCand[], deps: FinishDeps): FinisherReceipt {
  const copy = { jobs: { ...book.jobs } };
  const outcomes = runFinisher(copy, candidates, deps, true);
  const jobs = Object.fromEntries(Object.entries(copy.jobs).filter(([key, job]) => job !== book.jobs[key]));
  return { jobs, outcomes };
}
