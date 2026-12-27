// GOAL-FU-MAIN-C663B9A74003D7C9C79F-PROOF — verifies recovery failure 0993008180AC61E4FB3C-4228
// for supervisors/GOAL-SPOT-GATE-MIRROR-PUSH-PROOF:
//   C1/U1: the registered pack & scenario supervisors/GOAL-SPOT-GATE-MIRROR-PUSH-PROOF run green on main
//          and enforce gate_mirror readiness across pregate, full-gate, tsc, desk dispatch, and shard execution.
//   E1:    removing the PR #52776 `await` repair from GOAL-SPOT-GATE-MIRROR-PUSH-PROOF.ts reproduces
//          the scenario failure in an isolated copy; removing gate_mirror from readiness admits a mirror-less host.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { resolveSimKitPackRef } from '../../simkit/pack-ref.js';
import { gateMirrorScene } from '../ops/spot-gate-mirror-push.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as targetScenarios } from './GOAL-SPOT-GATE-MIRROR-PUSH-PROOF.js';

const SCENE_ID = 'GOAL-FU-MAIN-C663B9A74003D7C9C79F-PROOF';
const TARGET_REF = 'supervisors/GOAL-SPOT-GATE-MIRROR-PUSH-PROOF';
const TARGET_ID = 'GOAL-SPOT-GATE-MIRROR-PUSH-PROOF';
const TARGET_SOURCE_REL = 'src/ux-sim/sim-world/supervisors/GOAL-SPOT-GATE-MIRROR-PUSH-PROOF.ts';
const TARGET_TEST_REL = 'src/ux-sim/sim-world/supervisors/GOAL-SPOT-GATE-MIRROR-PUSH-PROOF.sim.test.ts';
const REPAIR_SNIPPET = 'const r = await gateMirrorScene(';
const UNREPAIRED_SNIPPET = 'const r = gateMirrorScene(';
const REPO_ROOT = resolve(import.meta.dir, '../../../..');

function rewriteRelativeImports(source: string, sourceFile: string): string {
  return source.replace(/(from\s+['"])(\.{1,2}\/[^'"]+)(['"])/g, (_all, prefix: string, rel: string, suffix: string) =>
    `${prefix}${resolve(dirname(sourceFile), rel)}${suffix}`);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: SCENE_ID,
    title: 'GOAL-SPOT-GATE-MIRROR-PUSH-PROOF runs green on main and fails when its repair is removed',
    async run(ctx) {
      // C1/U1: pack resolution matches the exact failing ref on main.
      const resolved = resolveSimKitPackRef(TARGET_REF, { packRoot: join(REPO_ROOT, 'src/ux-sim/worlds') });
      if (resolved.world !== 'supervisors' || !resolved.scenes.includes(TARGET_ID)) {
        return simWorldFailure(
          `Expected pack ref ${TARGET_REF} to resolve to supervisors/${TARGET_ID}, got ${JSON.stringify(resolved)}`,
          SCENE_ID,
        );
      }

      // C1/U1: execute the real target scenario through its registered entry point.
      const target = targetScenarios.find(s => s.id === TARGET_ID);
      if (!target) {
        return simWorldFailure(`Registered scenario ${TARGET_ID} is missing`, SCENE_ID);
      }
      const targetOutcome = await target.run(ctx);
      if (!targetOutcome.ok) {
        return simWorldFailure(`Target scenario ${TARGET_ID} failed: ${targetOutcome.diff ?? 'unknown'}`, SCENE_ID);
      }

      // Verify product gate_mirror invariant and mutant independently via the real scene driver.
      const direct = await gateMirrorScene(mkdtempSync(join(ctx.universeRoot, 'fu-c663-direct-')));
      if (direct.mutantTsc !== null) {
        return simWorldFailure(
          `Expected mirror-less mutant without gate_mirror to be admitted to tsc (null), got ${String(direct.mutantTsc)}`,
          SCENE_ID,
        );
      }
      if (JSON.stringify(direct.deskAssignments) !== '["sim-seeded"]' || JSON.stringify(direct.shardHosts) !== '["sim-seeded"]') {
        return simWorldFailure(
          `Expected only sim-seeded for desk/shard work, got desk=${JSON.stringify(direct.deskAssignments)} shard=${JSON.stringify(direct.shardHosts)}`,
          SCENE_ID,
        );
      }
      ctx.recorder.event('fu-main-c663b9a74003d7c9c79f.target-green', {
        ref: TARGET_REF,
        seed: ctx.seed,
        engine: ctx.engine,
        deskAssignments: direct.deskAssignments,
        shardHosts: direct.shardHosts,
        mutantTsc: direct.mutantTsc,
      });

      // E1: removing the PR #52776 `await` repair from GOAL-SPOT-GATE-MIRROR-PUSH-PROOF.ts reproduces the failure.
      const targetSourcePath = join(REPO_ROOT, TARGET_SOURCE_REL);
      const targetTestPath = join(REPO_ROOT, TARGET_TEST_REL);
      const originalSource = readFileSync(targetSourcePath, 'utf8');
      if (originalSource.split(REPAIR_SNIPPET).length !== 2) {
        return simWorldFailure(`Repair snippet "${REPAIR_SNIPPET}" missing or ambiguous in ${TARGET_SOURCE_REL}`, SCENE_ID);
      }

      const mutantDir = mkdtempSync(join(ctx.universeRoot, 'fu-c663-mutant-'));
      try {
        const mutantScenePath = join(mutantDir, 'GOAL-SPOT-GATE-MIRROR-PUSH-PROOF.ts');
        const mutantTestPath = join(mutantDir, 'GOAL-SPOT-GATE-MIRROR-PUSH-PROOF.sim.test.ts');
        const mutantSource = rewriteRelativeImports(
          originalSource.replace(REPAIR_SNIPPET, UNREPAIRED_SNIPPET),
          targetSourcePath,
        );
        const mutantTest = rewriteRelativeImports(
          readFileSync(targetTestPath, 'utf8').replace('./GOAL-SPOT-GATE-MIRROR-PUSH-PROOF.js', mutantScenePath),
          targetTestPath,
        );
        writeFileSync(mutantScenePath, mutantSource);
        writeFileSync(mutantTestPath, mutantTest);

        const before = spawnSync(process.execPath, ['test', mutantTestPath], {
          cwd: REPO_ROOT,
          encoding: 'utf8',
          timeout: 60_000,
          env: { ...process.env, FORCE_COLOR: '0' },
        });
        const output = `${before.stdout ?? ''}\n${before.stderr ?? ''}`;
        const failedAsExpected = !before.error
          && !before.signal
          && before.status === 1
          && output.includes(`(fail) ${TARGET_REF}`)
          && /^\s*0 pass\s*$/m.test(output)
          && /^\s*1 fail\s*$/m.test(output);
        if (!failedAsExpected) {
          return simWorldFailure(
            `Removing the repair did not reproduce ${TARGET_REF} failure (status=${String(before.status)} err=${before.error?.message ?? 'none'}): ${output.slice(-2000)}`,
            SCENE_ID,
          );
        }
        ctx.recorder.event('fu-main-c663b9a74003d7c9c79f.mutant-red', {
          ref: TARGET_REF,
          status: before.status,
          pass: 0,
          fail: 1,
        });
      } finally {
        rmSync(mutantDir, { recursive: true, force: true });
      }

      return { ok: true };
    },
  },
];
