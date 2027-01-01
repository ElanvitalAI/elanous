// The PR's live-talk proof and main's names/refusal proof share the real talk door.
import assert from 'node:assert/strict';
import { simWorldScenarios as talk } from './REBUILD-PR-63337-PROOF.js';
import { simWorldScenarios as names } from './GOAL-LAND-REPAIR-63410-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-67143-PROOF',
  title: 'Live talk retains its recording and main’s names and refusal',
  async run(ctx) {
    assert.deepEqual(await talk[0]!.run(ctx), { ok: true });
    assert.deepEqual(await names[0]!.run(ctx), { ok: true });
    return { ok: true };
  },
}];
