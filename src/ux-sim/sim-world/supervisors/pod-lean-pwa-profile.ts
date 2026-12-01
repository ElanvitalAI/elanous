// SIM-WORLD supervisors · POD-LEAN-PWA-PROFILE (0.4.6 P1 · TC)
// Proves:
//   1. Non-PWA goal in a Pod worktree skips apps/pwa dependency prep (0 install calls, method=lean-skipped).
//   2. PWA goal prepares apps/pwa (1 install call).
//   3. Lean worktree whose diff later touches a PWA-reachable file hydrates apps/pwa on demand at gate time
//      and completes pwa-build with measured: true.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  goalTouchesPwa,
  preparePwaDependenciesOnDemand,
  prepareWorktreeDependencies,
} from '../../../git-fs/worktree.js';
import { runDependencyChangeGate } from '../../../self-implement/dependency-change-gate.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

function seedRepo(base: string): { root: string; wt: string } {
  const root = join(base, 'repo');
  const wt = join(base, 'wt');
  for (const dir of [root, wt]) {
    mkdirSync(join(dir, 'apps/pwa/src'), { recursive: true });
    mkdirSync(join(dir, 'src/core'), { recursive: true });
    writeFileSync(join(dir, 'package.json'), '{"name":"sim-root","dependencies":{}}');
    writeFileSync(join(dir, 'bun.lock'), 'sim-lock-root\n');
    writeFileSync(join(dir, 'apps/pwa/package.json'), '{"name":"sim-pwa","dependencies":{"next":"15.0.0"}}');
    writeFileSync(join(dir, 'apps/pwa/bun.lock'), 'sim-lock-pwa\n');
    writeFileSync(join(dir, 'apps/pwa/src/page.tsx'), "import { val } from '../../../src/core/shared.js'; export default val;\n");
    writeFileSync(join(dir, 'src/core/shared.ts'), 'export const val = 42;\n');
  }
  return { root, wt };
}

async function scenePodLeanPwaProfile(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const base = join(ctx.universeRoot, `pod-lean-pwa-s${seed}`);
  const { root, wt } = seedRepo(join(base, 'lean'));

  const leanGoalTouches = goalTouchesPwa({ goalTitle: `fix(loops): seed ${seed} scheduler`, goalDescription: 'src/loops/registry.ts' });
  const pwaGoalTouches = goalTouchesPwa({ goalTitle: `feat(pwa): seed ${seed} space page`, goalDescription: 'apps/pwa/src/app/page.tsx' });
  if (leanGoalTouches || !pwaGoalTouches) {
    return fail('goal-classification-mismatch', `lean=${leanGoalTouches} pwa=${pwaGoalTouches}`);
  }

  // 1. Lean goal -> 0 apps/pwa installs
  let leanPwaCalls = 0;
  prepareWorktreeDependencies(
    root,
    wt,
    { dependencyFallbackRoot: join(base, 'no-baked'), skipPwaDependencies: true },
    {
      installDependencies: (targetTree) => {
        if (targetTree.endsWith('apps/pwa')) leanPwaCalls += 1;
        mkdirSync(join(targetTree, 'node_modules'), { recursive: true });
        return { status: 0, stderr: '' };
      },
    },
  );
  if (leanPwaCalls !== 0 || existsSync(join(wt, 'apps/pwa/node_modules'))) {
    return fail('lean-installed-pwa', `leanPwaCalls=${leanPwaCalls}`);
  }

  // 2. PWA goal -> 1 apps/pwa install
  const { root: pwaRoot, wt: pwaWt } = seedRepo(join(base, 'pwa'));
  let fullPwaCalls = 0;
  prepareWorktreeDependencies(
    pwaRoot,
    pwaWt,
    { dependencyFallbackRoot: join(base, 'no-baked'), skipPwaDependencies: false },
    {
      installDependencies: (targetTree) => {
        if (targetTree.endsWith('apps/pwa')) fullPwaCalls += 1;
        mkdirSync(join(targetTree, 'node_modules'), { recursive: true });
        return { status: 0, stderr: '' };
      },
    },
  );
  if (fullPwaCalls !== 1) return fail('pwa-goal-missed-install', `fullPwaCalls=${fullPwaCalls}`);

  // 3. Lean worktree + PWA-reachable change at gate -> on-demand hydration -> measured: true
  let hydrated = 0;
  const gate = runDependencyChangeGate({
    cwd: wt,
    changedFiles: ['src/core/shared.ts'],
    preparePwaDeps: () => {
      hydrated += 1;
      preparePwaDependenciesOnDemand(
        root,
        wt,
        { dependencyFallbackRoot: join(base, 'no-baked') },
        {
          installDependencies: (targetTree) => {
            mkdirSync(join(targetTree, 'node_modules/next'), { recursive: true });
            writeFileSync(join(targetTree, 'node_modules/next/package.json'), '{"name":"next"}');
            return { status: 0, stderr: '' };
          },
        },
      );
    },
    run: () => ({ status: 0, stdout: 'built', stderr: '' }),
  });

  if (hydrated !== 1 || !gate.passed || gate.measured !== true) {
    return fail('on-demand-hydrate-failed', JSON.stringify({ hydrated, gate }));
  }

  ctx.recorder.event('sup:pod-lean-pwa-profile', {
    seed,
    engine: ctx.engine,
    leanPwaCalls,
    fullPwaCalls,
    onDemandHydrated: hydrated,
    measured: gate.measured,
  });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'POD-LEAN-PWA-PROFILE',
    title: 'POD-LEAN-PWA-PROFILE: lean goal skips apps/pwa (0 calls), PWA goal installs (1 call), and lean+PWA-reachable change hydrates on demand with measured=true',
    run: scenePodLeanPwaProfile,
  },
];
