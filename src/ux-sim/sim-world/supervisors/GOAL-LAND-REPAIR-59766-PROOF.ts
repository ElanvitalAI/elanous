import { join } from 'node:path';
import { ladderScene } from '../fleet/capsule-isolation-ladder.js';
import { runSubagentVerbMakeL2b } from '../enterprise/subagent-verb-make-l2b.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-59766-PROOF',
  title: 'L2b repair alongside the current isolation ladder',
  async run(ctx) {
    const ladder = await ladderScene(join(ctx.universeRoot, 'ladder'), 'mixed');
    if (!ladder.ok) return { ok: false, reason: 'Isolation ladder failed', diff: JSON.stringify(ladder) };
    const body = await runSubagentVerbMakeL2b(join(ctx.universeRoot, 'body'));
    return body.ok ? { ok: true } : { ok: false, reason: 'L2b body failed', diff: JSON.stringify(body) };
  },
}];
