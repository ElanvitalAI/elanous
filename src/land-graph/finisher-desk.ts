// The tick owns the finisher book. The worker returns only the entries it changed,
// so settling older pregates in the tick cannot be overwritten by the worker.
import { readFinisherConcurrency } from './finisher-knob.js';
import { skipHeadMove } from './smart-merge/head-move.js';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { collect, submit, TERMINAL, type DeskStore, type Job, type JobKinds } from '../kit/gate-desk/index.js';
import { jobKey, runFinisher, type FinishBook, type FinishCand, type FinishDeps, type FinishOutcome } from './finisher.js';

export const FINISHER_KIND = 'land-finisher';
export const FINISHER_BY = 'land-graph-finisher';

export interface FinisherReceipt {
  readonly jobs: FinishBook['jobs'];
  readonly outcomes: FinishOutcome[];
}

export interface FinisherCompletion {
  readonly key: string;
  readonly receipt?: FinisherReceipt;
  readonly why?: string;
}

/** Batches and head moves share a requester budget. Their PRs wait for collection. */
export interface FinisherDesk {
  headMoves?(): readonly number[];
  submitHeadMove?(pr: FinishCand['pr'], observed: number): string | null;
  open(): readonly number[];
  submit(candidates: readonly FinishCand[]): string;
  collect(apply: (result: FinisherCompletion) => void): void;
}

export function finisherCandidates(job: Job): FinishCand[] {
  return JSON.parse(job.params.candidates ?? '[]') as FinishCand[];
}

export function finisherDesk(store: DeskStore, kinds: JobKinds, now: () => number = Date.now, stateRoot?: string): FinisherDesk {
  const room = () => store.list().filter(j => j.by === FINISHER_BY && j.kind === FINISHER_KIND && !TERMINAL.has(j.status)).length < readFinisherConcurrency(stateRoot);
  return {
    headMoves: () => store.list().filter(j => j.by === FINISHER_BY && j.kind === FINISHER_KIND && j.params.observed && !TERMINAL.has(j.status))
      .flatMap(j => finisherCandidates(j).map(c => c.pr.number)),
    submitHeadMove: (pr, observed) => !room() ? null : submit(store, kinds, {
      kind: FINISHER_KIND, by: FINISHER_BY,
      params: { batch: randomUUID(), observed: String(observed), candidates: JSON.stringify([{ pr, kind: 'refresh' }]) },
    }, now()).job.key,
    open: () => store.list().filter(j => !j.params.observed)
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
