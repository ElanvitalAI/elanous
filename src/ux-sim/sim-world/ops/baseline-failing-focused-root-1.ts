// BASELINE-FAILING-FOCUSED-ROOT-1 — The identified focused tests pass against the corrected main behavior.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseTrainSituations } from '../../../land-graph/train/adapt.js';
import { runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import type { SimWorldScenario } from '../types.js';

const ROOT = resolve(import.meta.dir, '../../../..');
const sha = (n: number): string => n.toString(16).padStart(40, '0');
const makeCar = (pr: number, file: string): Car => ({
  pr,
  head: sha(pr),
  files: [file],
  changedLines: 10,
  priorRefusals: 0,
  receipt: `PREGATE-GREEN/${pr}-sim`,
});

async function runTrainCase(universeRoot: string, name: string, queue: Car[], failingPr?: number) {
  const policy = parseLandTrainPolicy(readFileSync(join(ROOT, 'graphs/policies/land-train.yaml'), 'utf8'));
  const situations = parseTrainSituations(readFileSync(join(ROOT, 'graphs/land/train-situations.yaml'), 'utf8'));
  const root = join(universeRoot, name);
  mkdirSync(root, { recursive: true });
  let mainSeq = 1;
  let clock = Date.UTC(2026, 11, 8, 8, 0);
  const history = new Set<string>([sha(0xa000 + mainSeq)]);
  const landed: number[] = [];
  const ports: TrainPorts = {
    async main() { return sha(0xa000 + mainSeq); },
    async build(_m, cars) { return { commit: sha(0xb000 + cars.length), merged: [...cars], conflicts: [] }; },
    async check(_c, _m, cars) {
      clock += 60_000;
      const bad = failingPr !== undefined ? cars.find((c) => c.pr === failingPr) : undefined;
      return bad
        ? { verdict: 'red', detail: `baseline-failing-focused in #${bad.pr}`, signature: `focused:${bad.pr}` }
        : { verdict: 'green', detail: 'focused green', signature: '' };
    },
    async land(c, receipt) {
      if (!history.has(receipt.main)) return { landed: false, detail: 'stale main' };
      landed.push(c.pr);
      mainSeq += 1;
      history.add(sha(0xa000 + mainSeq));
      clock += 60_000;
      return { landed: true, detail: 'landed', mergeSha: sha(0xa000 + mainSeq) };
    },
    now: () => clock,
    ledger: () => {},
    situations: () => situations,
    history: () => [],
  };
  try {
    const res = await runLandTrain(queue, ports, policy, { root });
    return { res, landed };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'BASELINE-FAILING-FOCUSED-ROOT-1',
    title: 'The identified focused tests pass against the corrected main behavior',
    async run(ctx) {
      const clean = await runTrainCase(ctx.universeRoot, 'clean-baseline', [
        makeCar(501, 'src/a.ts'),
        makeCar(502, 'src/b.ts'),
        makeCar(503, 'src/c.ts'),
      ]);
      assert.equal(clean.res.status, 'done');
      assert.deepEqual(clean.landed, [501, 502, 503]);
      assert.equal(clean.res.culprits.length, 0);

      const isolated = await runTrainCase(ctx.universeRoot, 'isolated-culprit', [
        makeCar(601, 'src/x.ts'),
        makeCar(602, 'src/y.ts'),
        makeCar(603, 'src/z.ts'),
      ], 602);
      assert.equal(isolated.res.status, 'done');
      assert.deepEqual([...isolated.landed].sort(), [601, 603]);
      assert.deepEqual(isolated.res.culprits.map((c) => c.pr), [602]);

      ctx.recorder.event('focused-baseline.verified', {
        cleanLanded: clean.landed.length,
        isolatedCulprit: isolated.res.culprits.map((c) => c.pr),
      });
      return { ok: true };
    },
  },
];
