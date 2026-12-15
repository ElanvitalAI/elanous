// C1/U1: run the existing DSP-card, rotated 60k-note ledger proof in this isolated universe.
// E1: also pin JSON __proto__ as an own meta property and the exact serialized fold.
import { foldCases, type CaseRow } from '../../../kit/case-ledger/index.js';
import { simWorldScenarios as dspProof } from '../supervisors/GOAL-DSP-ACT-HOT-PATH-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DSP-ACT-HOT-PATH',
  title: 'DSP act ledger fold and last-tick timings',
  async run(ctx) {
    const rows = JSON.parse('[{"id":"x","domain":"incident","state":"detected","at":"1","by":"a","why":"open","meta":{"__proto__":{"safe":true},"x":1}},{"id":"x","domain":"incident","state":"detected","note":true,"at":"2","by":"b","why":"merge","meta":{"__proto__":{"safe":false},"x":2}}]') as CaseRow[];
    const cases = foldCases(rows);
    const expected = '[{"id":"x","domain":"incident","subject":"x","owner":"?","slaMin":60,"state":"detected","detectedAt":"1","updatedAt":"2","meta":{"__proto__":{"safe":false},"x":2},"history":[{"state":"detected","at":"1","by":"a","why":"open"},{"state":"detected","at":"2","by":"b","why":"merge","note":true}]}]';
    if (JSON.stringify(cases) !== expected || !Object.hasOwn(cases[0]!.meta, '__proto__'))
      return { ok: false, diff: 'E1: serialized case or own __proto__ meta differs from literal' };
    return await dspProof[0]!.run(ctx);
  },
}];
