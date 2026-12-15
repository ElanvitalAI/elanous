import { decide, type Facts } from '../../../land-graph/land-graph.js';
import { popupAddressScenario } from '../els/ELS-POPUP-CLI-ADDRESS.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-46042-PROOF',
  title: 'CLI preparation and mobile handoff pass before the repaired head can land',
  async run(ctx) {
    const handoff = await popupAddressScenario.run(ctx);
    if (!handoff.ok) return handoff;

    const head = 'b'.repeat(40);
    const oldHead = '0daf5184cf4d05c2d81f0e5d89a8aaf9660b6bbb';
    const focused = ['src/cli/els-popup-terminal-cli.test.ts'];
    const facts: Facts = {
      pr: { number: 46042, head, title: 'Exercise CLI preparation and mobile terminal handoff',
        base: 'main', state: 'OPEN', draft: false, author: 'fixture', files: ['src/cli/els-popup-terminal-cli.ts'] },
      receipt: { dir: ctx.universeRoot, rawDir: ctx.universeRoot, head, host: 'fixture', focused },
      olderReceiptHead: null, focused: { pass: 1, fail: 0 }, hold: null, security: [], landedBefore: false,
    };
    const outcomes = {
      green: decide(facts).action,
      missing: decide({ ...facts, receipt: null }).cls,
      stale: decide({ ...facts, receipt: { ...facts.receipt!, head: oldHead }, olderReceiptHead: oldHead }).cls,
      conflict: decide({ ...facts, receipt: { ...facts.receipt!, red: { failed: [{ name: 'merge-main', exit: 1 }] } } }).cls,
      red: decide({ ...facts, focused: { pass: 0, fail: 1 } }).cls,
    };
    ctx.recorder.event('land.repair.admission', outcomes);
    return outcomes.green === 'land' && outcomes.missing === 'no-receipt' && outcomes.stale === 'stale-head'
      && outcomes.conflict === 'merge-conflict' && outcomes.red === 'baseline-failing-focused'
      ? { ok: true }
      : { ok: false, diff: JSON.stringify(outcomes) };
  },
}];
