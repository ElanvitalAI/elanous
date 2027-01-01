import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, readLedger, type ConductorPorts, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadMissionHarvestPolicy } from '../../../kit/fleet-conductor/mission-harvest.js';
import { decide, type Facts } from '../../../land-graph/land-graph.js';
import { loadReviewHoldPolicy, reviewAdmission, type ReviewRecord } from '../../../land-graph/review-hold.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-55319-PROOF',
  title: 'PR #55319 preserves adopted cancellation outcomes and lands with a clearing review and green same-head receipt',
  async run(ctx) {
    // 1. Adopted cancelled mission keeps its cancelled outcome (not overwritten by harvestOutcomes)
    const dir = join(ctx.universeRoot!, 'conductor');
    mkdirSync(dir, { recursive: true });
    const now = new Date('2026-12-28T09:00:00Z');
    const at = now.toISOString();
    const goals: Ledger['goals'] = {
      'ADOPTED-CANCEL': {
        id: 'ADOPTED-CANCEL', kind: 'implement', title: 'ADOPTED-CANCEL', version: 'test', world: 'land',
        priority: 'P1', done: '', route: 'goal', why: '', status: 'placed', batch: 'ADOPTED-CANCEL',
        host: 'worker', attempts: 1, at, triedHosts: [],
      },
    };
    const batches: Ledger['batches'] = {
      'ADOPTED-CANCEL': {
        id: 'ADOPTED-CANCEL', at, host: 'worker', executionPath: 'mission', hostClass: 'local',
        goalKinds: { 'ADOPTED-CANCEL': 'implement' }, state: 'placed', goals: ['ADOPTED-CANCEL'], account: null,
        adopted: { cell: 'ADOPTED-CANCEL', branch: 'fleet/work', checkout: 'work/tree', base: 'main', seat: 'worker' },
      },
    };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches, pregates: {} }));
    const ports = {
      hosts: () => ['worker'],
      readMission: () => ({ status: 'cancelled', summary: 'Officially cancelled' }),
      cancelledMissionWork: () => ({ branch: 'fleet/work', ahead: 2 }),
      brainWorked: () => {},
    } as unknown as ConductorPorts;
    const d = { dir, now, policy: loadFleetConductorPolicy(), missionHarvest: loadMissionHarvestPolicy(), runId: 'sim-55319', ports };
    nodeHarvest(d);
    const l = readLedger(d);
    assert.equal(l.goals['ADOPTED-CANCEL']!.status, 'verified');
    assert.equal(l.goals['ADOPTED-CANCEL']!.attempts, 1);
    assert.equal(l.batches['ADOPTED-CANCEL']!.outcomes?.length, 1);
    assert.equal(l.batches['ADOPTED-CANCEL']!.outcomes?.[0]?.class, 'cancelled');

    // 2. Land-graph admission for PR #55319
    const oldHead = 'ef85d8b5d641835ad6d13d116e4086e18016aeb2';
    const head = 'c'.repeat(40);
    const pr = {
      number: 55319, head, title: 'fleet: OFFICIAL-CANCEL-IS-NOT-A-FAILURE', base: 'main',
      state: 'OPEN', draft: false, author: 'fixture',
      files: ['src/kit/fleet-conductor/execution-yield.ts', 'src/kit/fleet-conductor/failure-causes.ts', 'src/kit/fleet-conductor/graph-nodes.ts'],
    } satisfies Facts['pr'];
    const receipt = {
      dir: ctx.universeRoot, rawDir: ctx.universeRoot, head, host: 'fixture',
      focused: ['src/kit/fleet-conductor/execution-yield.test.ts', 'src/kit/fleet-conductor/graph-nodes.test.ts'],
    };
    const failed: ReviewRecord = { head: oldHead, verdict: 'fail', at: '2026-12-28T07:00:00Z', reviewer: 'fixture', must: 1, security: 0 };
    const passed: ReviewRecord = { head, verdict: 'pass', at: '2026-12-28T08:00:00Z', reviewer: 'fixture', must: 0, security: 0 };
    const policy = loadReviewHoldPolicy();
    const admission = (reviews: ReviewRecord[]) => reviewAdmission({
      pr: pr.number, head, title: pr.title, labels: [], files: pr.files, pregateSecurity: null,
      landHold: null, reviews, waivers: [], now: Date.parse('2026-12-28T09:00:00Z'),
      carries: () => ({ same: false, unmeasured: false, reason: 'The repair resolves merge conflicts with main' }),
    }, policy);
    const facts: Facts = {
      pr, receipt, olderReceiptHead: null, focused: { pass: 10, fail: 0 },
      hold: null, security: [], landedBefore: false, reviewHold: admission([failed, passed]),
    };
    const green = decide(facts);
    const stale = decide({ ...facts, receipt: { ...receipt, head: oldHead }, olderReceiptHead: oldHead });
    const red = decide({ ...facts, focused: { pass: 9, fail: 1 } });
    const conflict = decide({ ...facts, receipt: { ...receipt, red: { failed: [{ name: 'merge-main', exit: 1 }] } } });
    const unreviewed = decide({ ...facts, reviewHold: admission([failed]) });
    const outcomes = { green: green.action, stale: stale.cls, red: red.cls, conflict: conflict.cls, unreviewed: unreviewed.cls };
    ctx.recorder.event('land.repair.55319.admission', outcomes);
    return green.action === 'land' && stale.cls === 'stale-head' && red.cls === 'baseline-failing-focused'
      && conflict.cls === 'merge-conflict' && unreviewed.cls === 'review-required'
      ? { ok: true }
      : { ok: false, diff: JSON.stringify(outcomes) };
  },
}];
