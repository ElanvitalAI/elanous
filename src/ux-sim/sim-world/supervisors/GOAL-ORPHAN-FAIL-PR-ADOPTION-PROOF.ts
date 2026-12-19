// GOAL-ORPHAN-FAIL-PR-ADOPTION-PROOF — the cell's done-when scene (eln sim run supervisors/GOAL-ORPHAN-FAIL-PR-ADOPTION-PROOF).
// It runs the ORPHAN-FAIL-PR-ADOPTION scene unchanged: synthetic open PRs on the real DSP node path (kit/orphan-pr runOrphanAdopt ⊕
// kit/owner-body) with the shipped policy — an orphaned review-FAIL PR becomes one DSP supply row; fresh / alive / placed /
// unmeasured PRs do not; 7+ days → a close-candidate row; a dead receiver chain → proxy request ⊕ one OP card. One scene body.
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as base } from './orphan-fail-pr-adoption.js';

const scene = base.find(s => s.id === 'ORPHAN-FAIL-PR-ADOPTION');
if (!scene) throw new Error('ORPHAN-FAIL-PR-ADOPTION scene missing');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...scene,
  id: 'GOAL-ORPHAN-FAIL-PR-ADOPTION-PROOF',
  title: `GOAL proof · ${scene.title}`,
}];
