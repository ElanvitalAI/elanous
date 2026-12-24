import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { classifyGhQuotaFailure } from '../../../land-guard/direct-land-git.js';
import { runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { isGhMergeFailure } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const sha = (n: number) => n.toString(16).padStart(40, '0');
const ids = [101, 102, 103, 104];
const cars: Car[] = ids.map(pr => ({ pr, head: sha(pr), files: [`src/zone-${pr}/x.ts`], changedLines: 40, priorRefusals: 0, receipt: `GREEN/${pr}` }));
const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));

async function scene(root: string, failures: number[], red = false, hold = false) {
  let main = 1, checks = 0; const builds: number[][] = [], checked: number[][] = [], lands: number[] = [], rows: Record<string, unknown>[] = [], receipts: number[][] = [], green = new Map<string, number[]>();
  const ports: TrainPorts = {
    main: async () => sha(main),
    build: async (_tip, cs) => { builds.push(cs.map(c => c.pr)); return { commit: sha(1000 + builds.length), merged: [...cs], conflicts: [] }; },
    check: async (commit, _tip, cs) => { checks++; checked.push(cs.map(c => c.pr)); if (red && checks === 2) return { verdict: 'red', detail: 'rest is red', signature: 'rest-red' }; green.set(commit, cs.map(c => c.pr)); return { verdict: 'green', detail: 'green' }; },
    land: async (c, receipt) => {
      receipts.push(Object.keys(receipt.prs).map(Number));
      if (JSON.stringify(green.get(receipt.commit)) !== JSON.stringify(Object.keys(receipt.prs).map(Number))) throw Error('land received an unchecked bundle');
      if (hold && c.pr === 101) return { landed: false, held: true, stopTrain: true, detail: 'held: lock' };
      if (failures.includes(c.pr)) { const detail = 'rc=1 land direct: graph stopped at merge: failed: gh failed (rc=1): GitHub refused merge (rc=1)'; return { landed: false, held: true, stopTrain: true, mergeFailed: isGhMergeFailure({ landed: false, detail }), detail }; }
      lands.push(c.pr); main++; return { landed: true, detail: 'landed' };
    },
    now: () => 0, ledger: row => { rows.push(row); },
  };
  const result = await runLandTrain(cars, ports, policy, { root });
  return { builds, checked, lands, receipts, back: result.sentBack.map(x => x.pr), rows: rows.filter(x => x.event === 'train.car-skipped') };
}
export const CASES = ['TRAIN-ONE-FAILED-MERGE-LEAVES-THE-REST', 'TRAIN-SECOND-FAILED-MERGE-STOPS', 'TRAIN-REST-RED-LANDS-NOTHING', 'TRAIN-MERGE-HOLD-STOPS', 'TRAIN-FAILED-MERGE-SAYS-WHY'] as const;
export async function redOf(name: typeof CASES[number], root: string): Promise<string | null> {
  if (name === CASES[4]) {
    const reason = classifyGhQuotaFailure(1, '[land-train-stamp] ok PR #1\nGitHub: merge refused\n', '').reason;
    const empty = classifyGhQuotaFailure(1, '[land-train-stamp] ok PR #1\n', '').reason;
    return reason.includes('GitHub: merge refused') && empty.includes('exit 1, no words from gh') ? null : JSON.stringify({ reason, empty });
  }
  const got = await scene(root, name === CASES[1] ? [101, 102] : [101], name === CASES[2], name === CASES[3]);
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const rechecked = got.checked.some(cs => same(cs, [102, 103, 104])) && got.builds.some(cs => same(cs, [102, 103, 104]));
  const noOld = got.receipts.slice(1).every(cs => !cs.includes(101));
  const ok = name === CASES[0] ? same(got.lands, [102, 103, 104]) && same(got.back, [101]) && rechecked && noOld && got.rows.some(r => r.pr === 101 && r.head === sha(101) && typeof r.detail === 'string' && same(r.cars, [102, 103, 104]))
    : name === CASES[1] ? same(got.lands, []) && same(got.back, ids) && rechecked && noOld
    : name === CASES[2] ? got.lands.length === 0 && rechecked && noOld
    : same(got.lands, []) && same(got.back, ids) && got.rows.length === 0;
  return ok ? null : JSON.stringify(got);
}
export const simWorldScenarios: readonly SimWorldScenario[] = CASES.map(id => ({ id, title: id, async run(ctx) {
  const red = await redOf(id, join(ctx.universeRoot, id)); ctx.recorder.event('train.merge-scene', { id, red }); return red ? simWorldFailure(red) : { ok: true };
} }));
