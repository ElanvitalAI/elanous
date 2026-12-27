// TRAIN-REST-RED-FINDS-THE-CAR — When the recheck of the rest is red, the train finds the red car and lands the others
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { isGhMergeFailure } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const sha = (n: number) => n.toString(16).padStart(40, '0');
const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));

interface RunSpec {
  readonly ids: readonly [number, number, number, number];
  readonly failMergePr: number;
  readonly isRed: (prs: readonly number[], landed: readonly number[]) => boolean;
}

async function runScenario(root: string, spec: RunSpec) {
  let main = 1;
  let afterMergeFail = false;
  const cars: Car[] = spec.ids.map(pr => ({
    pr,
    head: sha(pr),
    files: [`src/zone-${pr}/x.ts`],
    changedLines: 40,
    priorRefusals: 0,
    receipt: `GREEN/${pr}`,
  }));
  const builds: number[][] = [];
  const checked: number[][] = [];
  const lands: number[] = [];
  const rows: Record<string, unknown>[] = [];
  const receipts: number[][] = [];
  const green = new Map<string, number[]>();

  const ports: TrainPorts = {
    main: async () => sha(main),
    build: async (_tip, cs) => {
      builds.push(cs.map(c => c.pr));
      return { commit: sha(1000 + builds.length), merged: [...cs], conflicts: [] };
    },
    check: async (commit, _tip, cs) => {
      const prs = cs.map(c => c.pr);
      checked.push(prs);
      if (afterMergeFail && spec.isRed(prs, lands)) {
        return { verdict: 'red', detail: `red for ${prs.join(',')}`, signature: `red:${prs.join(',')}` };
      }
      green.set(commit, prs);
      return { verdict: 'green', detail: 'green' };
    },
    land: async (c, receipt) => {
      const receiptPrs = Object.keys(receipt.prs).map(Number);
      receipts.push(receiptPrs);
      if (JSON.stringify(green.get(receipt.commit)) !== JSON.stringify(receiptPrs)) {
        throw new Error('land received an unchecked bundle');
      }
      if (c.pr === spec.failMergePr) {
        afterMergeFail = true;
        const detail = 'rc=1 land direct: graph stopped at merge: failed: gh failed (rc=1): GitHub refused merge (rc=1)';
        return { landed: false, held: true, stopTrain: true, mergeFailed: isGhMergeFailure({ landed: false, detail }), detail };
      }
      lands.push(c.pr);
      main++;
      return { landed: true, detail: 'landed' };
    },
    now: () => 0,
    ledger: row => { rows.push(row); },
  };

  const result = await runLandTrain(cars, ports, policy, { root });
  const sentBack = result.sentBack.map(x => x.pr);
  const culprits = result.culprits.map(x => x.pr);
  return {
    lands,
    sentBack,
    culprits,
    rejectedAfterMergeFail: [...culprits, ...sentBack].filter(pr => pr !== spec.failMergePr),
    checked,
    builds,
    receipts,
    tipRechecks: rows.filter(r => r.event === 'train.tip-recheck'),
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'TRAIN-REST-RED-FINDS-THE-CAR',
    title: 'When the recheck of the rest is red, the train finds the red car and lands the others',
    async run(ctx) {
      const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

      // C1 / U1: First of four merges fails; one of the remaining three (103) is red; only 103 is sent back, 102 and 104 land.
      const c1 = await runScenario(join(ctx.universeRoot, 'c1'), {
        ids: [101, 102, 103, 104],
        failMergePr: 101,
        isRed: (prs) => prs.includes(103),
      });
      ctx.recorder.event('train.rest-red.c1', c1);

      const c1Ok =
        same([...c1.lands].sort((a, b) => a - b), [102, 104]) &&
        c1.sentBack.includes(101) &&
        same(c1.rejectedAfterMergeFail, [103]) &&
        c1.tipRechecks.some(r => r.verdict === 'red' && same(r.cars, [102, 103, 104])) &&
        c1.receipts.slice(1).every(cs => !cs.includes(101) && !cs.includes(103));
      if (!c1Ok) return simWorldFailure(`C1 failed: ${JSON.stringify(c1)}`, 'C1 single red car not isolated');

      // E1: Two cars (202, 203) are red only together; after 201 fails to merge, 202 and 204 land and only 203 is sent back.
      const e1 = await runScenario(join(ctx.universeRoot, 'e1'), {
        ids: [201, 202, 203, 204],
        failMergePr: 201,
        isRed: (prs, landed) => (prs.includes(202) || landed.includes(202)) && (prs.includes(203) || landed.includes(203)),
      });
      ctx.recorder.event('train.rest-red.e1', e1);

      const e1Ok =
        same([...e1.lands].sort((a, b) => a - b), [202, 204]) &&
        e1.sentBack.includes(201) &&
        same(e1.rejectedAfterMergeFail, [203]) &&
        e1.tipRechecks.some(r => r.verdict === 'red' && same(r.cars, [202, 203, 204])) &&
        e1.receipts.slice(1).every(cs => !cs.includes(201) && !cs.includes(203));
      if (!e1Ok) return simWorldFailure(`E1 failed: ${JSON.stringify(e1)}`, 'E1 pairwise red car not isolated');

      ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0, calls: c1.checked.length + e1.checked.length });
      return { ok: true };
    },
  },
];
