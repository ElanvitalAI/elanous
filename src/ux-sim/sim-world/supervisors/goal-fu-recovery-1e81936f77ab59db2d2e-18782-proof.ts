import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveSimKitPackRef } from '../../simkit/pack-ref.js';
import { simWorldScenarios as rehearsal } from '../desktop/wingrid-roll-out-rehearsed-on-clones.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-1E81936F77AB59DB2D2E-18782-PROOF',
  title: 'Rollout rehearsal failure stays repaired',
  async run(ctx) {
    try {
      const target = 'desktop/WINGRID-ROLL-OUT-REHEARSED-ON-CLONES';
      const resolved = resolveSimKitPackRef(target);
      if (resolved.world !== 'desktop' || JSON.stringify(resolved.scenes) !== '["WINGRID-ROLL-OUT-REHEARSED-ON-CLONES"]') throw Error('target registration does not resolve');
      const scene = rehearsal.find(item => item.id === 'WINGRID-ROLL-OUT-REHEARSED-ON-CLONES');
      if (!scene) throw Error('target scene is missing');
      const outcome = await scene.run(ctx);
      if (!outcome.ok) throw Error(`target rehearsal failed: ${outcome.diff ?? 'unknown'}`);

      // An isolated pack universe with no rehearsal registration reproduces the reported lookup failure.
      const root = mkdtempSync(join(ctx.universeRoot, 'missing-scene-'));
      try {
        mkdirSync(join(root, 'packs'), { recursive: true });
        writeFileSync(join(root, 'sim-world-desktop.yaml'), 'schema: 1\nworld: desktop\nscenarios: []\n');
        let message = '';
        try { resolveSimKitPackRef(target, { packRoot: root }); }
        catch (error) { message = String(error); }
        if (!message.includes('desktop has no pack shard or scene named WINGRID-ROLL-OUT-REHEARSED-ON-CLONES')) throw Error(`missing-scene failure not reproduced: ${message}`);
      } finally { rmSync(root, { recursive: true, force: true }); }
      ctx.recorder.event('rollout.recovery.proof', { registered: true, rehearsal: 'passed', missingRegistration: 'refused' });
      return { ok: true };
    } catch (error) {
      return simWorldFailure('rollout-recovery-proof', String(error));
    }
  },
}];
