// ALL-ELANOUS-DIFF-LIVE-2 — Keep the same goal paths scoped independently across three plain-folder arms.
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scopeGoalPathsAcrossPlainFolderArms } from '../../../self-implement/goal-text-path-scope.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function runArmScopeScene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = mkdtempSync(join(ctx.universeRoot, `all-elanous-arm-scope-s${ctx.seed}-${ctx.engine}-`));
  try {
    const arms = (['all-elanous', 'mixed', 'external-only'] as const).map((id) => {
      const folderRoot = join(root, id);
      mkdirSync(join(folderRoot, 'reports'), { recursive: true });
      return { id, folderRoot: realpathSync(folderRoot) };
    });

    if (arms.some((arm) => existsSync(join(arm.folderRoot, '.git')))) {
      return { ok: false, reason: 'unexpected-git-dir', diff: 'arms must be plain folders without .git' };
    }

    writeFileSync(join(arms[0]!.folderRoot, 'sales.csv'), 'region,amount\nnorth,120\n');
    writeFileSync(join(arms[0]!.folderRoot, 'reports/summary.md'), '# Arm 1 existing\n');
    writeFileSync(join(arms[1]!.folderRoot, 'sales.csv'), 'region,amount\nsouth,80\n');
    symlinkSync(join(arms[0]!.folderRoot, 'reports/summary.md'), join(arms[2]!.folderRoot, 'reports/escape.md'));

    const goals = [
      [
        'Summarize sales.csv into reports/summary.md',
        'Boundary decision: do not touch legacy/archive.md',
        '> Diagnostic: inspect ../mixed/reports/other.md',
      ].join('\n'),
      [
        'Write index.html and check reports/escape.md without reading ../all-elanous/sales.csv',
        '## SCOPE BOUNDARY',
        '- reports/ignored.md',
      ].join('\n'),
    ];

    const scoped = scopeGoalPathsAcrossPlainFolderArms(arms, goals);
    const obs = scoped.map((arm) => ({
      armId: arm.armId,
      g0Existing: arm.goals[0]!.existingPaths,
      g0New: arm.goals[0]!.newTargetPaths,
      g1New: arm.goals[1]!.newTargetPaths,
      g1Rejected: arm.goals[1]!.rejectedPaths,
      boundaryRemoved: !arm.goals[0]!.scopedText.includes('legacy/archive.md')
        && !arm.goals[1]!.scopedText.includes('reports/ignored.md'),
    }));

    const want = [
      {
        armId: 'all-elanous',
        g0Existing: ['sales.csv', 'reports/summary.md'],
        g0New: [],
        g1New: ['index.html', 'reports/escape.md'],
        g1Rejected: ['../all-elanous/sales.csv'],
        boundaryRemoved: true,
      },
      {
        armId: 'mixed',
        g0Existing: ['sales.csv'],
        g0New: ['reports/summary.md'],
        g1New: ['index.html', 'reports/escape.md'],
        g1Rejected: ['../all-elanous/sales.csv'],
        boundaryRemoved: true,
      },
      {
        armId: 'external-only',
        g0Existing: [],
        g0New: ['sales.csv', 'reports/summary.md'],
        g1New: ['index.html'],
        g1Rejected: ['../all-elanous/sales.csv', 'reports/escape.md'],
        boundaryRemoved: true,
      },
    ];

    const ok = JSON.stringify(obs) === JSON.stringify(want);
    if (!ok) {
      return { ok: false, reason: 'arm-scope-mismatch', diff: JSON.stringify({ obs, want }) };
    }

    ctx.recorder.event('self-implement.arm-scope', {
      seed: ctx.seed,
      engine: ctx.engine,
      arms: scoped.length,
      goals: goals.length,
    });
    ctx.recorder.event('simkit.metric', {
      name: 'all_elanous_diff_live_arm_scope_verified',
      value: 1,
    });
    return { ok: true };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ALL-ELANOUS-DIFF-LIVE-ARM-SCOPE',
    title: 'Three plain-folder arms retain independent goal scope',
    run: runArmScopeScene,
  },
];
