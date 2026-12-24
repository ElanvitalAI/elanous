import { vetoFor, type PrInfo } from '../../../land-graph/land-graph.js';
import { recordCapsuleOverride } from '../../../land-graph/capsule-refusal.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAPSULE-REFUSAL-HELD-AT-LAND',
  title: 'Capsule refusal holds the landing line',
  async run(ctx) {
    const pr: PrInfo = { number: 17, head: 'a'.repeat(40), base: 'main', draft: false, state: 'OPEN', title: 'Change', author: 'anyone', files: [], body: 'workspace-requires-child-harness: subagent result not exported' };
    const deps = { org: {}, judHold: () => null, stateRoot: ctx.universeRoot };
    const held = vetoFor(deps, {}, pr);
    const normal = vetoFor(deps, {}, { ...pr, number: 18, body: 'Normal change' });
    ctx.recorder.event('land.capsule-veto', { held, normal });
    if (held !== 'Capsule security refusal: workspace-requires-child-harness: subagent result not exported') return { ok: false, diff: 'refusal must hold with its reason' };
    if (normal !== null) return { ok: false, diff: 'normal PR must not be held by this rule' };
    recordCapsuleOverride(ctx.universeRoot, 17, pr.head, 'Human inspected the refusal', 'CROWN');
    if (vetoFor(deps, {}, pr) !== null) return { ok: false, diff: 'human override must release exact head' };
    if (vetoFor(deps, {}, { ...pr, head: 'b'.repeat(40) }) !== 'Capsule security refusal: workspace-requires-child-harness: subagent result not exported') return { ok: false, diff: 'new head must be held again' };
    return { ok: true };
  },
}];
