// TRAIN-LANE-DOUBLE-CLAIM scenes (OP 12-10 00:12 KST · train.jsonl: GREEN 6-car train [44816 44813 44759 44821 44824 44826] — the
// single-PR land graph merged 44816 · 44813 · 44824 during the bundle check → «state MERGED» transport holds → the WHOLE train went
// back · landed 0 · the same shape 11× in 3000 rows). The REAL graph (graphs/land/train.yaml) over fake ports · shipped policy.
//   ① 6-car train · 3 cars merged by the other lane after the check → the other 3 land on the SAME check · sent back 0
//   ② one car merged by the other lane between two lands → it leaves the train, the rest keep landing
//   ③ the two ledgers the lanes already write are the claim: an open graph `landing` row · a train take not served back
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
// Load the real runner once so a cold module import cannot consume a scenario's timeout.
import { runGraph } from '../../graph-runner/runner.js';
import { graphLandingClaims, trainBoardedClaims, type LedgerRow } from '../land-graph.js';
import { runLandTrain, type TrainPorts } from './body.js';
import { parseLandTrainPolicy, type Car } from './plan.js';

const ROOT = resolve(import.meta.dir, '../../..');
const POLICY = parseLandTrainPolicy(readFileSync(join(ROOT, 'graphs/policies/land-train.yaml'), 'utf8'));
const sha = (n: number) => n.toString(16).padStart(40, '0');
const PRS = [44816, 44813, 44759, 44821, 44824, 44826];
const car = (pr: number): Car => ({ pr, head: sha(pr), files: [`src/k/${pr}.ts`], changedLines: 40, priorRefusals: 0, receipt: `PREGATE-GREEN/${pr}-sim` });

/** `mergedBy(pr, checked, landsSoFar)` = the other lane has merged this car (same head) by now. */
function world(mergedBy: (pr: number, checked: boolean, lands: number) => boolean) {
  let checked = false;
  const checks: number[][] = []; const lands: number[] = []; const rows: Record<string, unknown>[] = [];
  const ports: TrainPorts = {
    async main() { return sha(0xa000 + lands.length); },
    async build(_m, cars) { return { commit: sha(0xb000 + checks.length), merged: [...cars], conflicts: [] }; },
    async check(_c, _m, cars) { checks.push(cars.map((c) => c.pr)); checked = true; return { verdict: 'green', detail: 'sim green', signature: '' }; },
    async land(c) { lands.push(c.pr); return { landed: true, detail: 'sim land', mergeSha: sha(0xc000 + lands.length) }; },
    async verifyReceipt(c) {
      if (mergedBy(c.pr, checked, lands.length)) return { why: 'state MERGED' };
      return { reviewRequired: false, head: c.head, receipt: c.receipt };
    },
    now: () => Date.parse('2026-12-10T00:12:00+09:00'),
    ledger: (e) => { rows.push(e); },
  };
  return { ports, checks, lands, rows };
}
const run = async (w: ReturnType<typeof world>) => {
  const root = mkdtempSync(join(tmpdir(), 'train-double-claim-'));
  try { return await runLandTrain(PRS.map(car), w.ports, POLICY, { root, runGraph }); } finally { rmSync(root, { recursive: true, force: true }); }
};

describe('TRAIN-LANE-DOUBLE-CLAIM (shipped policy · real graph)', () => {
  test('① 3 of 6 cars merged by the single-PR lane during the check → the other 3 land on the same check · nothing sent back', async () => {
    const other = new Set([44816, 44813, 44824]);
    const w = world((pr, checked) => checked && other.has(pr));
    const r = await run(w);
    console.log(`[double-claim ①] landed ${w.lands.join(',')} · by-other ${w.rows.filter((x) => x.event === 'train.landed-by-other').map((x) => x.pr).join(',')} · sent back ${r.sentBack.length} · checks ${w.checks.length}`);
    expect(w.lands).toEqual([44759, 44821, 44826]);
    expect(r.sentBack).toEqual([]);
    expect(w.checks).toEqual([PRS]);
    expect(w.rows.filter((x) => x.event === 'train.landed-by-other').map((x) => x.pr)).toEqual([44816, 44813, 44824]);
  });

  test('② a car merged by the other lane between two lands leaves the train; the rest keep landing', async () => {
    const w = world((pr, _checked, lands) => pr === 44824 && lands >= 2);
    const r = await run(w);
    expect(w.lands).toEqual([44816, 44813, 44759, 44821, 44826]);
    expect(w.rows.filter((x) => x.event === 'train.landed-by-other').map((x) => x.pr)).toEqual([44824]);
    expect(r.sentBack).toEqual([]);
  });

  test('③ claims come from the ledgers the lanes already write', () => {
    const row = (pr: number, event: LedgerRow['event'], head = sha(pr)) => ({ at: '2026-12-10T00:00:00Z', pr, head, mode: 'live', event }) as LedgerRow;
    expect([...graphLandingClaims([row(1, 'landing'), row(2, 'landing'), row(2, 'landed'), row(3, 'landing'), row(3, 'refused'), row(4, 'landing', sha(9)), row(4, 'landed')])])
      .toEqual([[1, sha(1)], [4, sha(9)]]);
    expect([...trainBoardedClaims([
      { event: 'train.take', prs: [10, 11, 12] }, { event: 'train.serve-done', cars: [10, 11] }, { event: 'train.intake', prs: [13] }, { event: 'train.serve-crash', cars: [13] },
    ])]).toEqual([12]);
  });
});
