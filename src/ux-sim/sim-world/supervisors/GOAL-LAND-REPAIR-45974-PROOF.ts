import { tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-45974-PROOF',
  title: 'The landing tick pins a red head and admits the repaired head with its own green receipt',
  async run(ctx) {
    const oldHead = '9e2b5b20d97c698f92ab081e48ffddc12f4fd2c1';
    const newHead = 'b'.repeat(40);
    let pr: PrInfo = {
      number: 45974, head: oldHead, base: 'main', state: 'OPEN', draft: false,
      title: 'p0: landing decision budget', author: 'fixture', files: ['docs/landing.md'],
    };
    let green = false;
    const deps: LandDeps = {
      now: () => new Date('2026-12-15T00:00:00Z'), stateRoot: ctx.universeRoot, mode: 'shadow', slots: 1,
      listPrs: async () => [pr], prNow: async () => pr,
      receipt: (_number, head) => head === oldHead || green ? {
        head, dir: ctx.universeRoot, rawDir: ctx.universeRoot, host: 'fixture', focused: [],
        ...(head === oldHead ? { red: { failed: [{ name: 'changed-tsc', exit: 1 }] } } : {}),
      } : null,
      olderReceiptHead: () => oldHead, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
      land: async () => { throw new Error('Unexpected live landing'); }, post: () => {}, record: () => {},
      decideBudgetSec: 180, orderPriority: /\bp0\b/u,
    };
    const red = (await tickLand(deps)).decisions[0];
    pr = { ...pr, head: newHead };
    const stale = (await tickLand(deps)).decisions[0];
    green = true;
    const ready = (await tickLand(deps)).decisions[0];
    const actual = [red?.cls, stale?.cls, ready?.action, ready?.head];
    ctx.recorder.event('land.repair.admission', { actual });
    return red?.cls === 'pregate-red' && stale?.cls === 'stale-head'
      && ready?.action === 'land' && ready.head === newHead
      ? { ok: true } : { ok: false, diff: JSON.stringify(actual) };
  },
}];
