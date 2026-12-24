import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { changeUrgent, readUrgent } from '../../../land-graph/train/urgent.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { pickTrain, type QueueLine, type ServeDeps } from '../../../land-graph/train/queue.js';
import { resolveCars, shareOf } from '../../../land-graph/train/live.js';
import { setHold, clearHold } from '../../../land-graph/land-graph.js';
import { createReviewIndex, loadReviewHoldPolicy, reviewAdmission } from '../../../land-graph/review-hold.js';
import { world } from './canary-doors.js';
import { systemOwns } from '../../../land-graph/train/system-share.js';
import { emptyTrainResult } from '../../../land-graph/train/body.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'URGENT-PR-RIDES-FIRST', title: 'An urgent head rides first', async run(ctx) {
  const head = 'a'.repeat(40), urgent = 199, must = 101, plain = 102;
  const paths = { stateRoot: ctx.universeRoot, release: () => null };
  changeUrgent(paths.stateRoot, { pr: urgent, head, by: 'sim', why: 'urgent', at: 1 });
  const policy = parseLandTrainPolicy(readFileSync(new URL('../../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
  const run = async (on: boolean, list: boolean, blocked = '', share = 10, missingHead = false, moved = false) => {
    let rows: QueueLine[] = [plain, must, urgent].map(pr => ({ pr, note: `${pr === urgent && missingHead ? '' : `head=${head} `}receipt=green` }));
    const queue = { read: () => rows, take: (prs: number[]) => { rows = rows.filter(row => !prs.includes(row.pr)); }, requeue: () => {} };
    const deps = { queue, mustLandList: () => [must], urgentList: () => list ? readUrgent(paths.stateRoot) : [],
      outside: (pr: number, _head: string, p: typeof policy) => !systemOwns(pr, p.systemSharePct),
      resolve: async (prs: number[]) => ({ cars: prs.filter(pr => pr !== urgent || !['held', 'conflict'].includes(blocked)).map(pr => ({ pr, head: pr === urgent && moved ? 'b'.repeat(40) : head, files: [`${pr}.md`], changedLines: 1, priorRefusals: 0, receipt: 'green', ...(pr === urgent && blocked === 'review' ? { reviewRequired: true, reviewCleared: false } : {}) })),
        skipped: prs.includes(urgent) && ['held', 'conflict'].includes(blocked) ? [{ pr: urgent, why: blocked, ...(blocked === 'held' ? { hold: { head } } : {}) }] : [] }),
      runTrain: async () => emptyTrainResult(), ledger() {}, wait: async () => {} } as unknown as ServeDeps;
    const p = { ...policy, systemSharePct: share, urgentFirst: { on, boardWithinMin: 10, compareMin: 30 },
      train: { ...policy.train, freshFirst: 0, passedOverMax: undefined, wokenInARow: undefined }, intake: { ...policy.intake, boardReviewClearedOnly: true } };
    const result = await pickTrain(deps, p, new Set(), new Set(), () => {});
    return result.map(car => car.pr);
  };
  const on = await run(true, true), off = await run(false, true), absent = await run(false, false);
  const noHead = await run(true, true, '', 10, true), movedHead = await run(true, true, '', 100, true, true);
  const blocked = await Promise.all(['held', 'conflict', 'review'].map(why => run(true, true, why)));
  const w = await world(ctx.universeRoot, '100', { 50602: 'src/auth/session.ts' }); w.setNow('individual.clash_repairs', 1);
  const resolveOne = () => resolveCars([50504], w.paths, w.deps, undefined, () => null, { ledger() {}, clashesLater: true });
  setHold(w.paths.stateRoot, 50504, 'wait', 'OP'); const heldReal = await resolveOne(); clearHold(w.paths.stateRoot, 50504);
  w.clash(50504); const conflictReal = await resolveOne(); w.clash(50504, true);
  const reviewDir = join(w.dir, 'config', 'review-results'); rmSync(reviewDir, { recursive: true, force: true }); mkdirSync(reviewDir, { recursive: true }); w.deps.reviewHold = p => reviewAdmission({ pr: p.number, head: p.head, title: p.title, labels: [], files: p.files, landHold: null, pregateSecurity: { status: 'PASS', candidates: 0 }, postLand: false, now: Date.now(), reviews: createReviewIndex(join(w.dir, 'config'), () => true)(p.number), waivers: [], carries: () => ({ same: false, unmeasured: false, reason: 'sim' }) }, loadReviewHoldPolicy()); const reviewReal = await resolveCars([50602], w.paths, w.deps, undefined, () => null, { ledger() {}, clashesLater: true });
  const shares = [shareOf(paths, urgent, 10, head, true), shareOf(paths, urgent, 10, head, false), shareOf(paths, urgent, 0, head, true), shareOf(paths, urgent, 10, 'b'.repeat(40), true)];
  const got = { on, off, absent, noHead, movedHead, blocked, shares, heldReal, conflictReal, reviewReal };
  ctx.recorder.event('land.urgent-first', got);
  return noHead[0] === urgent && movedHead[0] === must && on[0] === urgent && on.indexOf(must) > 0 && on.indexOf(plain) > 0 && JSON.stringify(off) === JSON.stringify(absent)
    && blocked.every(cars => !cars.includes(urgent)) && !heldReal.cars.length && !conflictReal.cars.length
    && reviewReal.cars.some(car => car.reviewRequired && !car.reviewCleared) && shares.join(',') === '100,10,0,10'
    ? { ok: true } : { ok: false, reason: 'urgent order or guards differ', diff: JSON.stringify(got) };
} }];
