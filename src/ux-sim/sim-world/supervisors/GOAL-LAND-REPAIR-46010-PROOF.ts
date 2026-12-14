import { decide, type Facts } from '../../../land-graph/land-graph.js';
import { simWorldScenarios as pdfScenes } from '../desktop/browser-print-save-pdf.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-46010-PROOF',
  title: 'The browser PDF repair needs a green receipt for its current head',
  async run(ctx) {
    const pdf = await pdfScenes[0]!.run(ctx);
    if (!pdf.ok) return pdf;

    const oldHead = '1202ff69c6303ee8a1b7a80666ef47907f1a26cd';
    const head = '1234567890abcdef1234567890abcdef12345678';
    const receipt = {
      dir: ctx.universeRoot, rawDir: ctx.universeRoot, head, host: 'fixture',
      focused: ['src/tool-runtime/desktop-browser-print-pdf.test.ts'],
    };
    const facts: Facts = {
      pr: { number: 46010, head, title: 'Add desktop browser PDF print tool', base: 'main',
        state: 'OPEN', draft: false, author: 'fixture', files: ['src/browser-shared/browser-agent-actions.ts'] },
      receipt, olderReceiptHead: null, focused: { pass: 1, fail: 0 },
      hold: null, security: [], landedBefore: false,
    };
    const outcomes = {
      missing: decide({ ...facts, receipt: null }).cls,
      stale: decide({ ...facts, receipt: { ...receipt, head: oldHead }, olderReceiptHead: oldHead }).cls,
      conflict: decide({ ...facts, receipt: { ...receipt, red: { failed: [{ name: 'merge-main', exit: 1 }] } } }).cls,
      red: decide({ ...facts, focused: { pass: 0, fail: 1 } }).cls,
      green: decide(facts).action,
    };
    ctx.recorder.event('land.repair.admission', outcomes);
    return outcomes.missing === 'no-receipt' && outcomes.stale === 'stale-head'
      && outcomes.conflict === 'merge-conflict' && outcomes.red === 'baseline-failing-focused' && outcomes.green === 'land'
      ? { ok: true }
      : { ok: false, diff: JSON.stringify(outcomes) };
  },
}];
