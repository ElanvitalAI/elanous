// FU-RECOVERY-2545E3278DCBB9DC7ACD-20345-REST-OPEN — Prove the shipped #64704 undo-patch fixture,
// the pinned FU-RECOVERY-A4DD6FD9ADB8B540DCBF-5875 recovery path, and the recorded missing-proof failure.
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { resolveSimKitPackRef } from '../../simkit/pack-ref.js';
import { simWorldScenarios as a4ddProofScenes } from './goal-fu-recovery-a4dd6fd9adb8b540dcbf-5875-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const PATCH_REL = 'test/fixtures/undo-measure/fu-recovery-a4dd6fd9-e1.patch';
const GRAPH_NODES_REL = 'src/kit/fleet-conductor/graph-nodes.ts';
const MISSING_PROOF_REF = 'supervisors/GOAL-ELAN-JUDGE-UNDO-MEASURE-UNDO-MEASURE-31E22155ACB319638A07A615-PROOF';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-RECOVERY-2545E3278DCBB9DC7ACD-20345-REST-OPEN',
  title: 'Shipped undo-patch fixture and recovery path hold; disabling mutation reverts individual no-detail holds',
  async run(ctx) {
    const tmp = mkdtempSync(join(ctx.universeRoot, 'fu-2545-rest-open-'));
    try {
      // C1 & U1: Exercise the pinned FU-RECOVERY-A4DD6FD9ADB8B540DCBF-5875 recovery path through its shipped scene.
      const a4ddProof = a4ddProofScenes.find(s => s.id === 'GOAL-FU-RECOVERY-A4DD6FD9ADB8B540DCBF-5875-PROOF');
      if (!a4ddProof) return simWorldFailure('GOAL-FU-RECOVERY-A4DD6FD9ADB8B540DCBF-5875-PROOF is missing');
      const a4ddOutcome = await a4ddProof.run(ctx);
      if (!a4ddOutcome.ok) return a4ddOutcome;

      // E1: Verify the #64704 take-out patch fixture stays applicable to graph-nodes.ts on main.
      const patchPath = join(REPO_ROOT, PATCH_REL);
      const patchText = readFileSync(patchPath, 'utf8');
      if (!patchText.includes('noDetailHoldReason([g.id])')) {
        return simWorldFailure('E1 undo patch no longer targets noDetailHoldReason([g.id])');
      }
      const check = spawnSync('git', ['apply', '--check', patchPath], { cwd: REPO_ROOT, encoding: 'utf8' });
      if (check.status !== 0) {
        return simWorldFailure(`E1 take-out patch failed git apply --check: ${check.stderr}`);
      }

      // C2: Apply the disabling mutation in an isolated temp repo and verify the individual hold repair is removed.
      const mutRepo = join(tmp, 'mut-repo');
      mkdirSync(join(mutRepo, 'src/kit/fleet-conductor'), { recursive: true });
      copyFileSync(join(REPO_ROOT, GRAPH_NODES_REL), join(mutRepo, GRAPH_NODES_REL));
      const applied = spawnSync('git', ['apply', patchPath], { cwd: mutRepo, encoding: 'utf8' });
      if (applied.status !== 0) {
        return simWorldFailure(`C2 disabling patch failed to apply in isolated repo: ${applied.stderr}`);
      }
      const mutatedSource = readFileSync(join(mutRepo, GRAPH_NODES_REL), 'utf8');
      if (mutatedSource.includes('noDetailHoldReason([g.id])')) {
        return simWorldFailure('C2 disabling mutation did not remove noDetailHoldReason([g.id])');
      }

      // Reproduce the recorded missing-scene lookup failure in an isolated pack root.
      const missingPackRoot = join(tmp, 'missing-pack');
      mkdirSync(join(missingPackRoot, 'packs'), { recursive: true });
      writeFileSync(join(missingPackRoot, 'sim-world-supervisors.yaml'), 'schema: 1\nworld: supervisors\nscenarios: []\n');
      let missingError = '';
      try {
        resolveSimKitPackRef(MISSING_PROOF_REF, { packRoot: missingPackRoot });
      } catch (error) {
        missingError = error instanceof Error ? error.message : String(error);
      }
      if (!missingError.includes('supervisors has no pack shard or scene named GOAL-ELAN-JUDGE-UNDO-MEASURE-UNDO-MEASURE-31E22155ACB319638A07A615-PROOF')) {
        return simWorldFailure(`missing-scene failure not reproduced: ${missingError}`);
      }

      ctx.recorder.event('fu-recovery-2545e3278dcbb9dc7acd-20345-rest-open', {
        a4ddProof: 'ok',
        e1PatchCheck: 'ok',
        disablingMutationApplied: true,
        missingSceneReproduced: true,
      });
      ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4, hints: 0, calls: 4 });
      return { ok: true };
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  },
}];
