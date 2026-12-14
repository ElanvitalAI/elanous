import { decide, type Facts } from '../../../land-graph/land-graph.js';
import { simWorldScenarios as paletteScenarios } from '../ops/weave-palette-no-hq-kits-1213.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-46030-PROOF',
  title: 'Verify Weave palettes and same-head landing admission',
  async run(ctx) {
    const palette = await paletteScenarios[0]!.run(ctx);
    if (!palette.ok) return palette;

    const head = 'a'.repeat(40);
    const focused = ['apps/pwa/src/components/editor/graph-editor-mode.test.ts'];
    const receipt = { dir: ctx.universeRoot, rawDir: ctx.universeRoot, head, host: 'fixture', focused };
    const facts: Facts = {
      pr: {
        number: 46030, head, title: 'Verify fresh and HQ Weave palettes', base: 'main',
        state: 'OPEN', draft: false, author: 'fixture', files: ['src/ux-sim/sim-world/ops/weave-palette-no-hq-kits-1213.ts'],
      },
      receipt, olderReceiptHead: null, focused: { pass: 6, fail: 0 },
      hold: null, security: [], landedBefore: false,
    };
    const conflict = decide({ ...facts, receipt: { ...receipt, red: { failed: [{ name: 'merge-main', exit: 1 }] } } });
    const stale = decide({ ...facts, receipt: { ...receipt, head: 'b'.repeat(40) }, olderReceiptHead: 'b'.repeat(40) });
    const draft = decide({ ...facts, pr: { ...facts.pr, draft: true } });
    const green = decide(facts);
    const observed = { conflict: conflict.cls, stale: stale.cls, draft: draft.action, green: green.action };
    ctx.recorder.event('land.repair.admission', observed);
    return conflict.cls === 'merge-conflict' && stale.cls === 'stale-head' && draft.action === 'skip' && green.action === 'land'
      ? { ok: true }
      : { ok: false, diff: JSON.stringify(observed) };
  },
}];
