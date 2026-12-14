import { decide, type Facts } from '../../../land-graph/land-graph.js';
import { simWorldScenarios as branding } from '../desktop/WIN-EXE-BRANDING.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-45784-PROOF',
  title: 'Windows branding repair requires a ready head and matching green evidence',
  async run(ctx) {
    const packaging = await branding[0]!.run(ctx);
    if (!packaging.ok) return packaging;

    const head = 'b'.repeat(40);
    const oldHead = 'e867882633d279ca3d2c91523b7aea26ed4bbddb';
    const receipt = { dir: ctx.universeRoot, rawDir: ctx.universeRoot, head, host: 'fixture',
      focused: ['apps/desktop/scripts/build-config.test.ts'] };
    const facts: Facts = {
      pr: { number: 45784, head, base: 'main', draft: false, state: 'OPEN', title: 'Windows executable branding',
        author: 'fixture', files: ['apps/desktop/electron-builder.config.cjs'] },
      receipt, olderReceiptHead: null, focused: { pass: 1, fail: 0 },
      hold: null, security: [], landedBefore: false,
    };
    const outcomes = {
      green: decide(facts).action,
      draft: decide({ ...facts, pr: { ...facts.pr, draft: true } }).action,
      stale: decide({ ...facts, receipt: { ...receipt, head: oldHead }, olderReceiptHead: oldHead }).cls,
      red: decide({ ...facts, receipt: { ...receipt, red: { failed: [{ name: 'rules', exit: 1 }] } } }).cls,
      conflict: decide({ ...facts, receipt: { ...receipt, red: { failed: [{ name: 'merge-main', exit: 1 }] } } }).cls,
    };
    ctx.recorder.event('land.repair.admission', outcomes);
    return outcomes.green === 'land' && outcomes.draft === 'skip' && outcomes.stale === 'stale-head'
      && outcomes.red === 'pregate-red' && outcomes.conflict === 'merge-conflict'
      ? { ok: true }
      : { ok: false, reason: 'Unexpected landing decision', diff: JSON.stringify(outcomes) };
  },
}];
