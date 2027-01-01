// Verify the existing fleet source-writer scene through the supervisors contract.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ladderScene } from '../fleet/capsule-isolation-ladder.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-93DC946E7815A19BA144CB5A-PROOF',
  title: 'Source writer isolation remains correct',
  async run(ctx) {
    const root = join(ctx.universeRoot, `source-writer-${ctx.engine}-${ctx.seed}`);
    const result = await ladderScene(root, 'source-writer');
    const unrelated = readFileSync(join(root, 'repo', 'note'), 'utf8');
    ctx.recorder.event('source-writer', { ...result, unrelated });
    if (!result.ok || JSON.stringify(result.counts) !== '[0,1,1,1]' || result.folders !== 1
      || JSON.stringify(result.states) !== '["done","done","done"]') {
      return simWorldFailure('source-writer check failed', JSON.stringify(result));
    }
    if (unrelated !== 'base') return simWorldFailure('unrelated change lost', unrelated);
    return { ok: true as const };
  },
}];
