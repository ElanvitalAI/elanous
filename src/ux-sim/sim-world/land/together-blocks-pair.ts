// TOGETHER-BLOCKS-PAIR — Two PRs that pass alone break types together; only the culprit PR is ejected
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const sha = (n: number) => n.toString(16).padStart(40, '0');
const assert: (ok: unknown, why: string) => asserts ok = (ok, why) => { if (!ok) throw Error(why); };

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'TOGETHER-BLOCKS-PAIR',
    title: 'Two PRs that pass alone break types together; only the culprit PR is ejected',
    async run(ctx) {
      try {
        const policy = parseLandTrainPolicy(readFileSync(resolve('graphs/policies/land-train.yaml'), 'utf8'));
        const mainSha = 'a140c422'.padEnd(40, '0');
        // U1: PR 50232 renames a type; PR 50271 still uses the old type name. Both pass solo.
        const pr50232: Car = { pr: 50232, head: sha(50232), files: ['src/kit/brain-door/door.ts'], changedLines: 12, priorRefusals: 0, receipt: 'GREEN-50232' };
        const pr50271: Car = { pr: 50271, head: sha(50271), files: ['src/release-loop/release-graph-exec.ts'], changedLines: 10, priorRefusals: 0, receipt: 'GREEN-50271' };

        const ledger: Record<string, unknown>[] = [];
        const checks: number[][] = [];
        let tick = 1_700_000_000_000;

        const ports: TrainPorts = {
          now: () => (tick += 1000),
          main: async () => mainSha,
          build: async (_m, cars) => ({
            commit: sha(0xb000 + cars.reduce((s, c) => s + c.pr, 0)),
            merged: [...cars],
            conflicts: [],
          }),
          check: async (_commit, _main, cars) => {
            const prs = cars.map(c => c.pr).sort((a, b) => a - b);
            checks.push(prs);
            // Combined pair breaks TS2322 in #50271's file; solo #50232 passes, solo #50271 passes on main alone
            // (until #50232 lands, or when attributed to #50271's file on combined check).
            if (prs.length === 2 && prs[0] === 50232 && prs[1] === 50271) {
              return {
                verdict: 'red',
                detail: 'src/release-loop/release-graph-exec.ts(14,5): error TS2322: old type name',
                signature: 'TS2322:old-type-name',
                failingFiles: ['src/release-loop/release-graph-exec.ts'],
              };
            }
            if (prs.length === 1 && prs[0] === 50271) {
              return {
                verdict: 'red',
                detail: 'src/release-loop/release-graph-exec.ts(14,5): error TS2322: old type name',
                signature: 'TS2322:old-type-name',
                failingFiles: ['src/release-loop/release-graph-exec.ts'],
              };
            }
            return { verdict: 'green', detail: 'types green', signature: '' };
          },
          land: async (car) => ({ landed: true, detail: `landed #${car.pr}`, mergeSha: sha(0xc000 + car.pr) }),
          ledger: (row) => { ledger.push(row); },
          predictor: () => ({ cars: {}, paths: {} }),
        };

        const result = await runLandTrain([pr50232, pr50271], ports, policy, { root: join(ctx.universeRoot, ctx.engine) });
        const landedPrs = result.landed.map(l => l.pr);
        const culpritPrs = result.culprits.map(c => c.pr);

        assert(checks.some(prs => prs.length === 2 && prs[0] === 50232 && prs[1] === 50271), `combined check did not run: ${JSON.stringify(checks)}`);
        assert(landedPrs.length === 1 && landedPrs[0] === 50232, `expected only #50232 to land, got ${JSON.stringify(landedPrs)}`);
        assert(culpritPrs.length === 1 && culpritPrs[0] === 50271, `expected #50271 to be ejected as culprit, got ${JSON.stringify(culpritPrs)}`);

        ctx.recorder.event('together-blocks-pair', { checks, landedPrs, culpritPrs });
        return { ok: true };
      } catch (e) {
        return simWorldFailure(String(e));
      }
    },
  },
];
