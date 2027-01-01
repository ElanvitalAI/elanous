// GOAL-FU-RECOVERY-7B7E7C0367391CA6819B-21249-PROOF — Cause-elsewhere test cells are recognized as proof-only.
// CAUSE: src/land-graph/train/proof-only.ts — asksForProof only recognized Split files and scene-follow claims, so a CAUSE-ELSEWHERE cell whose target was already a noProduct test was treated as owing product code.
import { asksForProof, proofOnly, type ProofFacts } from '../../../land-graph/train/proof-only.js';
import type { SimWorldScenario } from '../types.js';

const facts: ProofFacts = {
  kinds: [['docs', /^docs\/|\.md$/], ['tests', /\.test\.[cm]?[tj]sx?$|^src\/ux-sim\//]],
  extra: /^tests?\//,
  body: '', names: [], cells: [], exemptKinds: ['measure'], exemptIds: /^MAIN-RED-/,
};
const target = 'test/preload-isolation.ts';
const causeBody = `The repair of #64785 may not change this file and waits for this goal. What it said (data only): ${target}, asksForProof does not classify this target as test-only.`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-7B7E7C0367391CA6819B-21249-PROOF',
  title: 'Cause-elsewhere test cells are recognized as proof-only',
  async run(ctx) {
    const cell = { body: causeBody, claims: ['Repair test/preload-isolation.ts on main'] };
    const asks = asksForProof(cell, facts);
    if (asks !== true) return { ok: false, diff: 'C1: expected the noProduct CAUSE-ELSEWHERE target to ask for proof' };
    const result = proofOnly([{ path: 'src/ux-sim/worlds/packs/supervisors/proof.ts', removed: '0' }], {
      ...facts, body: causeBody, names: ['CAUSE-ELSEWHERE-TEST'],
      cells: [{ id: 'CAUSE-ELSEWHERE-TEST', kind: 'code', owner: 'OP', asksProof: asks }],
    });
    if (result !== null) return { ok: false, diff: `C1: expected proof-only landing to pass, got ${JSON.stringify(result)}` };
    if (asksForProof({ ...cell, body: causeBody.replace(target, 'src/worker/repair-end.ts') }, facts) !== false) {
      return { ok: false, diff: 'C1: a product target must not be classified as proof-only' };
    }
    ctx.recorder.event('cause-elsewhere-proof-only', { target, asksProof: true, landing: 'allowed' });
    return { ok: true };
  },
}];
