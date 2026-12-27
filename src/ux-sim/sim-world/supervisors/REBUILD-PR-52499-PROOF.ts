// REBUILD-PR-52499-PROOF — synthetic evidence for SC-079.
// Walk every surviving SC-079 scene through its real scenario entry point so the
// proof covers both the new rows and the boundaries retained by the source PR.
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios as organRename } from '../ops/organ-rename-stage-lead.js';
import { simWorldScenarios as pregateDeadline } from '../ops/pregate-detached-launch-deadline-fu.js';
import { simWorldScenarios as recoveryChain } from './GOAL-READINESS-RECOVERY-CHAIN-SLOW-PROOF.js';
import { simWorldScenarios as reviewDoors } from './REVIEW-LOOP-ELAN-BODY-DOORS.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const scenes = [organRename[0]!, pregateDeadline[0]!, recoveryChain[0]!, reviewDoors[0]!];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-52499-PROOF',
  title: 'Walk the SC-079 scenes and their retained boundaries',
  async run(ctx) {
    const failures: string[] = [];
    for (const scene of scenes) {
      const universeRoot = mkdtempSync(join(ctx.universeRoot, 'sc079-'));
      try {
        const result = await scene.run({ ...ctx, scenarioId: scene.id, universeRoot });
        ctx.recorder.event('sc079.scene', { id: scene.id, ok: result.ok });
        if (!result.ok) failures.push(`${scene.id}: ${result.diff ?? result.reason ?? 'failed'}`);
      } catch (error) {
        failures.push(`${scene.id}: ${String(error)}`);
        ctx.recorder.event('sc079.scene', { id: scene.id, ok: false });
      } finally {
        rmSync(universeRoot, { recursive: true, force: true });
      }
    }
    return failures.length ? simWorldFailure('SC-079 proof', failures.join('\n')) : { ok: true };
  },
}];
