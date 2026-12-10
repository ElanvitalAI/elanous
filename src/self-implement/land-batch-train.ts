// LAND-BATCH-TRAIN — one land tick as a batch train over the existing merge-train parts:
//   eligible (ready · not waiting on review · not held) → serial pins land alone, one gate each
//   → planTrain (files disjoint · known files only) → runTrain (ONE gate on the merged result · bisect on failure)
//   → land the passing PRs in input order (a land that fails stops the rest of this tick; they re-gate next tick).
// A PR waiting on review or a HOLD is in neither the batch nor the serial lane. No new merge or gate engine: integrate,
// gate and land are the caller's ports (the land graph / train manager wire their real ones; the sim wires fakes).
import { planTrain, runTrain, type TrainCandidate, type TrainDeferred, type TrainIntegration, type TrainObservation, type TrainVerdict } from './merge-train.js';

export interface LandBatchCandidate extends TrainCandidate {
  /** Review-required and still waiting on its review verdict. */
  readonly reviewPending?: boolean;
  /** An open HOLD names this PR. */
  readonly hold?: boolean;
  /** Must land alone (serial pin · e.g. a generated-file or hot-file writer). */
  readonly serialPin?: boolean;
}

export type LandBatchExcluded = { readonly number: number; readonly reason: 'review-pending' | 'hold' | 'not-ready' };
export type LandOutcome = { readonly number: number; readonly landed: boolean; readonly lane: 'batch' | 'serial'; readonly error?: string };

export interface LandBatchTrainPorts {
  readonly integrate: (batch: readonly TrainCandidate[]) => TrainIntegration | Promise<TrainIntegration>;
  readonly gate: (commitSha: string, prNumbers: number[]) => 'pass' | 'fail' | 'unmeasured' | Promise<'pass' | 'fail' | 'unmeasured'>;
  /** Land one PR (squash onto main). Throw or return false = not landed. */
  readonly land: (pr: LandBatchCandidate) => boolean | Promise<boolean>;
  readonly observe?: (data: TrainObservation) => void | Promise<void>;
}

export interface LandBatchTrainResult {
  readonly excluded: readonly LandBatchExcluded[];
  readonly serial: readonly number[];
  readonly batch: readonly number[];
  readonly deferred: readonly TrainDeferred[];
  readonly verdicts: readonly TrainVerdict[];
  readonly gatesRun: number;
  /** In landing order (serial lane first, then the batch in input order). */
  readonly landed: readonly LandOutcome[];
}

/** Pure: who may ride this tick. `ready === false` is a caller-supplied candidate the land graph does not consider ready. */
export function partitionLandCandidates(candidates: readonly (LandBatchCandidate & { readonly ready?: boolean })[]): {
  excluded: LandBatchExcluded[]; serial: LandBatchCandidate[]; rest: LandBatchCandidate[];
} {
  const seen = new Set<number>();
  const excluded: LandBatchExcluded[] = []; const serial: LandBatchCandidate[] = []; const rest: LandBatchCandidate[] = [];
  for (const c of candidates) {
    if (seen.has(c.number)) throw new Error(`duplicate PR: ${c.number}`);
    seen.add(c.number);
    if (c.ready === false) excluded.push({ number: c.number, reason: 'not-ready' });
    else if (c.reviewPending) excluded.push({ number: c.number, reason: 'review-pending' });
    else if (c.hold) excluded.push({ number: c.number, reason: 'hold' });
    else if (c.serialPin) serial.push(c);
    else rest.push(c);
  }
  return { excluded, serial, rest };
}

/** One tick of the batch train. `maxBatch` comes from the caller's policy (no default here). */
export async function runLandBatchTrain(candidates: readonly (LandBatchCandidate & { readonly ready?: boolean })[], ports: LandBatchTrainPorts,
  opts: { readonly maxBatch: number }): Promise<LandBatchTrainResult> {
  const { excluded, serial, rest } = partitionLandCandidates(candidates);
  const landed: LandOutcome[] = [];
  const verdicts: TrainVerdict[] = [];
  let gatesRun = 0;
  const landOne = async (pr: LandBatchCandidate, lane: LandOutcome['lane']): Promise<boolean> => {
    try {
      const ok = await ports.land(pr);
      landed.push({ number: pr.number, landed: ok, lane });
      return ok;
    } catch (error) {
      landed.push({ number: pr.number, landed: false, lane, error: (error instanceof Error ? error.message : String(error)).slice(0, 200) });
      return false;
    }
  };
  // serial pins: each alone through the same integrate → gate path (a one-PR train), landed before the batch
  for (const pr of serial) {
    const r = await runTrain([pr], { integrate: ports.integrate, gate: ports.gate, ...(ports.observe ? { observe: ports.observe } : {}) });
    gatesRun += r.gatesRun; verdicts.push(...r.verdicts);
    if (r.verdicts[0]?.verdict === 'pass' && !(await landOne(pr, 'serial'))) {
      return { excluded, serial: serial.map(p => p.number), batch: [], deferred: [], verdicts, gatesRun, landed };
    }
  }
  const { batch, deferred } = planTrain(rest, { maxBatch: opts.maxBatch });
  if (batch.length) {
    const r = await runTrain(batch, { integrate: ports.integrate, gate: ports.gate, deferred, ...(ports.observe ? { observe: ports.observe } : {}) });
    gatesRun += r.gatesRun; verdicts.push(...r.verdicts);
    const pass = new Set(r.verdicts.filter(v => v.verdict === 'pass').map(v => v.number));
    for (const pr of batch) {
      if (!pass.has(pr.number)) continue;
      if (!(await landOne(pr as LandBatchCandidate, 'batch'))) break;
    }
  }
  return { excluded, serial: serial.map(p => p.number), batch: batch.map(p => p.number), deferred, verdicts, gatesRun, landed };
}
