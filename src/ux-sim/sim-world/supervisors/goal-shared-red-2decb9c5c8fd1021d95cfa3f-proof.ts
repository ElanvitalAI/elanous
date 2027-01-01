import { strictEqual } from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios as recoveryScenes } from './goal-elan-gap-judge-butler-01a155674f8a7caa-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-2DECB9C5C8FD1021D95CFA3F-PROOF',
  title: 'Recovery moves waiting reviews and records the missing organ',
  async run(ctx) {
    try {
      // An unrelated checkout change must survive the recovery tick unchanged.
      const unrelated = join(ctx.universeRoot, 'checkout', 'unrelated-pr-change.txt');
      mkdirSync(join(ctx.universeRoot, 'checkout'), { recursive: true });
      writeFileSync(unrelated, 'unrelated pull request change\n');
      const recovery = recoveryScenes.find(scene => scene.id === 'GOAL-ELAN-GAP-JUDGE-BUTLER-01A155674F8A7CAA-PROOF');
      if (!recovery) return simWorldFailure('recovery scene missing');
      // The original scene exercises the real coordinator, registry and review body,
      // asserting both the missing-organ receipt and the movement of review_waiting.
      const result = await recovery.run({ ...ctx, seed: 4 });
      if (!result.ok) return result;
      strictEqual(readFileSync(unrelated, 'utf8'), 'unrelated pull request change\n');
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error));
    }
  },
}];
