import { tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const head = 'd'.repeat(40);
  const pr: PrInfo = { number: 50827, head, base: 'main', draft: false, state: 'OPEN', title: 'Repair supply merge', author: 'COS', files: ['src/res-graphs/spot-workers.ts'] };
  let receipt: ReturnType<LandDeps['receipt']> = null;
  let calls = 0;
  const deps: LandDeps = {
    stateRoot: ctx.universeRoot, mode: 'live', synthetic: true, slots: 1, now: () => new Date('2026-12-22T10:00:00Z'),
    listPrs: async () => [pr], prNow: async () => pr,
    receipt: (n, h) => n === 50827 && receipt?.head === h ? receipt : null,
    olderReceiptHead: () => null, focused: () => ({ pass: 5, fail: 0 }), security: () => [],
    land: async () => { calls++; return { rc: 0, text: '' }; }, post() {}, record() {},
  };
  const green = { dir: ctx.universeRoot, head, host: 'sim', rawDir: ctx.universeRoot,
    focused: ['src/ux-sim/sim-world/supervisors/GOAL-VALUE-RUBRIC-SUPPLY-PROOF.test.ts'], contractScenes: 'green' as const };
  receipt = { ...green, head: 'e'.repeat(40) };
  const stale = (await tickLand(deps)).decisions[0];
  receipt = { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }], failure: 'MAIN_MERGE_CONFLICT' } };
  const red = (await tickLand(deps)).decisions[0];
  const beforeGreen = calls;
  receipt = green;
  const accepted = (await tickLand(deps)).decisions[0];
  ctx.recorder.event('land-repair-50827', { stale, red, accepted, calls });
  if (stale?.action !== 'wait' || stale.cls !== 'no-receipt' || red?.action !== 'refuse' || red.cls !== 'merge-conflict' || beforeGreen !== 0 || accepted?.action !== 'land' || calls !== 1)
    return { ok: false, reason: 'Landing must reject stale and red receipts and accept the matching green receipt', diff: JSON.stringify({ stale, red, accepted, beforeGreen, calls }) };
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'LAND-REPAIR-50827-REST-REMAINING', title: 'Landing requires a green receipt for the repaired head', run }];
