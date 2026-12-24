// Negative-control evidence for the contract green guard.
import { join } from 'node:path';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { addItem, listChecklist, setItem } from '../../../release-loop/checklist.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { simWorldScenarios as priorScenes } from '../judge/cell-green-judge-only.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const proof = { kind: 'sim', ref: 'supervisors/P0-FIX-MERGE-PULLS-RAIL', status: 'exists' } as const;
const contract: GoalContract = { contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
  core: [{ id: 'C1', claim: 'Green needs a signature', security4: 'none', proof }],
  edges: [{ id: 'E1', case: 'Retry', expect: 'pinned', proof }],
  universe: [{ id: 'U1', universe: 'test', event: 'Write the board', proof }] };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RED-SCENES-JUDGE-SIGNS-REST-W3', title: 'Contract cell green requires a judge signature',
  async run(ctx) {
    const old = getElanousConfigDirOverride();
    setElanousConfigDir(join(ctx.universeRoot, 'independent'));
    try {
      addItem('9.9.8', { id: 'W3-GUARD', title: 'Guarded cell', contract });
      let refused = false;
      try { setItem('9.9.8', 'W3-GUARD', { status: 'green' }, 'OP'); } catch (error) {
        refused = String(error).includes('judge-butler signature');
      }
      const status = listChecklist('9.9.8').items.find(item => item.id === 'W3-GUARD')?.status;
      if (!refused || status !== 'yellow') return simWorldFailure(`independent guard: expected refusal and yellow, observed refused=${refused} status=${status}`);
      ctx.recorder.event('w3.guard', { refused, status });
    } finally { if (old) setElanousConfigDir(old); else resetElanousConfigDir(); }
    const prior = priorScenes.find(scene => scene.id === 'CELL-GREEN-JUDGE-ONLY');
    if (!prior) return simWorldFailure('prior judge scene missing');
    const outcome = await prior.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'prior') });
    if (!outcome.ok) return outcome;
    ctx.recorder.event('w3.prior-judge-scene', { passed: true });
    return { ok: true };
  },
}];
