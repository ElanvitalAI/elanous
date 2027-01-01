import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { enqueueCanonical, fileQueueStore, pickTrain } from '../../../land-graph/train/queue.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { applyTriage, livePrTriagePolicy, triageIndex, triageRows, type TriagePr } from '../../../kit/pr-aging/index.js';
import type { SimWorldScenario } from '../types.js';

const SCENE = 'GOAL-CHECK-LINE-PRODUCT-FIRST-TYPE-EARLY-PROOF';
const now = new Date('2026-12-23T04:10:00.000Z');

function triagePr(pr: number, path: string): TriagePr {
  return {
    pr, head: String(pr).repeat(40), base: 'main', draft: false, title: `fleet PR ${pr}`, labels: [],
    headAt: { at: now.getTime(), source: 'commit' }, held: false, green: null, olderReceipt: false,
    redSteps: [], landRefusals: [], cell: null, files: [path], body: '', headRef: `fleet/${pr}`,
  };
}

export async function exerciseProductFirstTypeEarly(universeRoot: string) {
  const queueFile = join(universeRoot, 'inspection.queue');
  for (const path of [queueFile, `${queueFile}.lk`, `${queueFile}.lock`]) writeFileSync(path, '');
  for (const line of [{ pr: 102, note: 'test-only' }, { pr: 101, note: 'product-code' }, { pr: 100, note: 'release' }]) {
    if (!enqueueCanonical(queueFile, line).ok) throw new Error('inspection enqueue refused');
  }
  const policy = parseLandTrainPolicy(readFileSync('graphs/policies/land-train.yaml', 'utf8'));
  let inspectionOrder: number[] = [];
  await pickTrain({
    queue: fileQueueStore(queueFile),
    resolve: async prs => ({
      cars: prs.map(pr => ({
        pr, head: String(pr).repeat(40), files: [pr === 102 ? 'docs/guide.md' : pr === 101 ? 'src/product.ts' : 'src/release.ts'],
        changedLines: 1, priorRefusals: 0, receipt: 'green',
      })), skipped: [],
    }),
    mustLandList: () => [100],
    runTrain: async () => { throw new Error('train must not run'); },
    ledger: () => {}, wait: async () => {},
  }, policy, new Set(), new Set(), undefined, undefined, undefined, false, new Map(), cars => {
    inspectionOrder = cars.map(car => car.pr);
    return cars;
  });

  const triagePolicy = livePrTriagePolicy();
  if (!triagePolicy) throw new Error('pr triage policy unavailable');
  const prs = [triagePr(101, 'src/product.ts'), triagePr(102, 'tests/product.test.ts')];
  const rows = triageRows(prs, triagePolicy, now.getTime(), triageIndex(prs, triagePolicy));
  const started: number[] = [];
  const applied = applyTriage(rows, triagePolicy, {
    expired: () => false,
    ready: () => ({ ok: true }),
    close: () => ({ ok: true }),
    launchPregate: pr => { started.push(pr); return { ok: true, log: `pregate-${pr}` }; },
    alive: () => false,
    incidents: () => ({ opened: [], open: 0 }),
  }, {}, now);
  const triageClasses = rows.map(row => row.cls);
  return { inspectionOrder, triageClasses, started, acts: applied.acts.map(act => ({ pr: act.pr, state: act.state })) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: SCENE,
  title: 'Product PRs lead the inspection line and type checks start before GREEN',
  async run(ctx) {
    const result = await exerciseProductFirstTypeEarly(ctx.universeRoot);
    ctx.recorder.event('check-line-product-first-type-early', result);
    // C1 line 1: an already-required PR remains first, then product code beats docs/tests despite arrival order.
    if (JSON.stringify(result.inspectionOrder) !== '[100,101,102]') {
      return { ok: false, diff: `product-first inspection order expected [100,101,102], got ${JSON.stringify(result.inspectionOrder)}` };
    }
    // C1 line 2: both incoming heads have no GREEN receipt, yet both pregates start in this arrival tick.
    if (JSON.stringify(result.triageClasses) !== '["pregate","pregate"]' || JSON.stringify(result.started) !== '[101,102]') {
      return { ok: false, diff: `immediate type startup expected classes [pregate,pregate] and starts [101,102], got ${JSON.stringify(result)}` };
    }
    return { ok: true };
  },
}, {
  id: 'GOAL-LAND-REPAIR-61567-PROOF',
  title: 'The repaired inspection and early pregate path',
  async run(ctx) {
    return simWorldScenarios[0]!.run(ctx);
  },
}];
