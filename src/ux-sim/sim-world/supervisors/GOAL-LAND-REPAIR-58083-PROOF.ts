// GOAL-LAND-REPAIR-58083-PROOF — the repaired PR scene stays green after main's host contract grew,
// and the landing tick admits only the repaired head with a green same-head receipt.
import { join, resolve } from 'node:path';
import { readLedger, tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { runSimWorldPackInProcess } from '../kernel.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PR_NUMBER = 58083;
const OLD_HEAD = '925e596e10ed67d35e4aa4e05968be6c6d331046';
const REPAIRED_HEAD = '4d2abd26fb6ee5dab21033d2650816c6ca161530';
const REPO_WORLDS = resolve(import.meta.dir, '../../worlds');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-58083-PROOF',
  title: 'PR #58083 stays green after the ComputerUseHost repair and lands once on its same-head receipt',
  async run(ctx) {
    const scene = await runSimWorldPackInProcess({
      world: 'desktop', seed: ctx.seed, engine: 'both', only: 'TRIO-LAYER-PICKER',
      runDir: join(ctx.universeRoot, 'trio-layer-picker'), packRoot: REPO_WORLDS,
      expectFile: join(REPO_WORLDS, 'expect/desktop/trio-layer-picker.json'), expectBaseFile: null,
    });
    if (scene.rows.length !== 2 || scene.rows.some(row => row.verdict !== 'pass')) {
      return simWorldFailure(JSON.stringify(scene.rows), 'the repaired desktop scene must pass on both engines');
    }

    const pr: PrInfo = {
      number: PR_NUMBER, head: REPAIRED_HEAD, base: 'main', draft: false, state: 'OPEN',
      title: 'fix: the faults a review named are gone (TRIO-LAYER-PICKER)', author: 'fixture',
      files: ['src/ux-sim/sim-world/desktop/finding-repair-trio-layer-picker.ts'],
    };
    let receipt: Receipt | null = {
      dir: ctx.universeRoot, rawDir: ctx.universeRoot, head: REPAIRED_HEAD, host: 'fixture',
      focused: ['src/ux-sim/sim-world/desktop/finding-repair-trio-layer-picker.ts'], focusedExit: 0,
    };
    let landCalls = 0;
    const landCallCount = () => landCalls;
    const makeDeps = (stateRoot: string): LandDeps => ({
      stateRoot, now: () => new Date('2026-12-26T00:00:00Z'), mode: 'live', synthetic: true, slots: 1,
      listPrs: async () => [pr], prNow: async () => pr,
      receipt: () => receipt, olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
      land: async () => { landCalls++; return { rc: 0, text: 'merged' }; }, post: () => {}, record: () => {},
    });

    receipt = { ...receipt, red: { failed: [{ name: 'merge-main', exit: 1 }] } };
    const conflict = await tickLand(makeDeps(join(ctx.universeRoot, 'conflict')));
    const conflictDecision = conflict.decisions.find(row => row.pr === PR_NUMBER);
    if (conflictDecision?.cls !== 'merge-conflict' || landCalls !== 0) {
      return simWorldFailure(JSON.stringify(conflictDecision), 'a merged-head conflict must stay pinned without landing');
    }

    receipt = { ...receipt, red: { failed: [{ name: 'changed-tsc', exit: 1 }] } };
    const red = await tickLand(makeDeps(join(ctx.universeRoot, 'changed-tsc')));
    const redDecision = red.decisions.find(row => row.pr === PR_NUMBER);
    if (redDecision?.cls !== 'pregate-red' || landCalls !== 0) {
      return simWorldFailure(JSON.stringify(redDecision), 'changed-tsc on main definitions must stay pinned without landing');
    }

    receipt = { ...receipt, red: undefined };
    const acceptedRoot = join(ctx.universeRoot, 'accepted');
    const accepted = await tickLand(makeDeps(acceptedRoot));
    const acceptedDecision = accepted.decisions.find(row => row.pr === PR_NUMBER);
    const landed = readLedger(acceptedRoot).find(row => row.pr === PR_NUMBER && row.event === 'landed');
    const repeated = await tickLand(makeDeps(acceptedRoot));
    if (acceptedDecision?.action !== 'land' || acceptedDecision.cls === 'pregate-red' || !landed
      || landed.head !== REPAIRED_HEAD || landCallCount() !== 1 || repeated.decisions.some(row => row.action === 'land')) {
      return simWorldFailure(JSON.stringify({ acceptedDecision, landed, repeated: repeated.decisions, landCalls: landCallCount() }), 'the repaired head must land once from a green same-head receipt');
    }

    ctx.recorder.event('land.repair.58083.proof', {
      pr: PR_NUMBER, oldHead: OLD_HEAD, repairedHead: REPAIRED_HEAD,
      conflict: conflictDecision?.cls, changedTsc: redDecision?.cls, accepted: acceptedDecision?.action,
      landedHead: landed.head, landCalls,
    });
    return { ok: true };
  },
}];
