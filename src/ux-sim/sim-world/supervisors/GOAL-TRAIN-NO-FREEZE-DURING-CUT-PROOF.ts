import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { heavyReason } from '../../../land-graph/train/fast-lane.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { pickTrain } from '../../../land-graph/train/queue.js';
import type { SimWorldScenario } from '../types.js';

export const policyText = readFileSync(new URL('../../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8');
export const policy = parseLandTrainPolicy(policyText);
export async function cutProof(root: string, cutAt: 'open' | 'closed' | 'after-board', release = false) {
  let cut = cutAt === 'open';
  const car: Car = { pr: 1, head: 'a'.repeat(40), receipt: 'synthetic-green',
    files: [release ? 'graphs/release/release.yaml' : 'src/display/layout.ts'], changedLines: 1, priorRefusals: 0 };
  const holds: string[] = [], checks: string[] = [], merged: number[] = [];
  const events: Record<string, unknown>[] = [];
  const board = () => {
    const why = heavyReason(car.files, policy, cut);
    return { ...car, reviewRequired: !!why, boarding: { lane: why ? 'review' as const : 'board' as const, reviewWhy: why ?? undefined,
      fingerprint: car.head, receipt: car.receipt, ownDiff: { mergeBase: 'main', changedLines: 1 }, reviewCleared: !why } };
  };
  const cars = await pickTrain({
    queue: { read: () => [{ pr: car.pr, note: '' }], take: () => {}, requeue: () => {} },
    resolve: async () => ({ cars: [board()], skipped: [] }),
    runTrain: async () => { throw Error('pick only'); },
    ledger: e => { events.push(e); }, wait: async () => {}, stop: () => true,
  }, policy, new Set(), new Set(), h => { holds.push(h.why); });
  const ports: TrainPorts = {
    now: () => Date.UTC(2026, 11, 21), ledger: e => { events.push(e); },
    main: async () => 'main',
    build: async (_base, cs) => ({ commit: 'composed', merged: [...cs], conflicts: [] }),
    check: async () => { checks.push('heavy'); return { verdict: 'green', detail: 'synthetic checks' }; },
    fast: { cut: () => cut, post: async () => {}, check: async () => {
      checks.push('fast');
      if (cutAt === 'after-board') cut = true;
      return { verdict: 'green', detail: 'synthetic focused checks' };
    } },
    land: async c => { merged.push(c.pr); return { landed: true, detail: 'synthetic merge' }; },
  };
  if (cars.length) await runLandTrain(cars, ports, policy, { root });
  return { boarded: cars.length, holds, checks, merged, events };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-TRAIN-NO-FREEZE-DURING-CUT-PROOF', title: 'Pinned release cut keeps ordinary train cars landing',
  async run(ctx) {
    const results = [];
    for (const cut of ['open', 'closed', 'after-board'] as const) for (const release of [false, true]) {
      const r = await cutProof(join(ctx.universeRoot, cut + '-' + release), cut, release);
      const hold = release && cut === 'open', stop = release && cut === 'after-board';
      const ok = r.boarded === (hold ? 0 : 1) && r.merged.length === (hold || stop ? 0 : 1) &&
        r.checks.join() === (hold ? '' : 'fast') && (!hold || r.holds.some(h => h.includes('release-cut')));
      results.push({ cut, release, ok, ...r });
    }
    ctx.recorder.event('train.cut-proof', { results });
    return results.every(r => r.ok) ? { ok: true } : { ok: false, reason: 'Cut routing regression', diff: JSON.stringify(results) };
  },
}];
