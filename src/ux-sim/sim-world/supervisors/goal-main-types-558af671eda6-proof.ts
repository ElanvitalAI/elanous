import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { simWorldScenarios as assignScenes } from './assign-not-at-zero-idle.js';
import { simWorldScenarios as recardScenes } from './recard-named-retry-fix.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-558AF671EDA6-PROOF',
  title: 'Reported supervisor scenes typecheck and run',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const files = [
      'src/ux-sim/sim-world/supervisors/assign-not-at-zero-idle.ts',
      'src/ux-sim/sim-world/supervisors/recard-named-retry-fix.ts',
    ];
    const compiler = spawnSync(join(repo, 'node_modules/.bin/tsgo'), [
      '--ignoreConfig', '--noEmit', '--strict', '--skipLibCheck', '--target', 'es2022',
      '--module', 'esnext', '--moduleResolution', 'bundler', '--types', 'bun-types', ...files,
    ], { cwd: repo, encoding: 'utf8', timeout: 120_000 });
    if (compiler.error || (compiler.status !== 0 && compiler.status !== 1)) {
      return simWorldFailure(`Focused compiler did not complete: ${compiler.error?.message ?? compiler.stderr}`, 'compiler');
    }
    const diagnostics = compiler.stdout.split('\n').filter(line => files.some(file => line.startsWith(`${file}(`)));
    if (diagnostics.length !== 0) return simWorldFailure(`Target type errors: ${diagnostics.join('; ')}`, 'type-error');
    if (compiler.status === 1 && !compiler.stdout.includes('error TS')) return simWorldFailure('Compiler failed without a diagnostic', 'compiler');
    ctx.recorder.event('supervisor-typecheck', { targetDiagnostics: diagnostics, otherDiagnostics: compiler.stdout.split('\n').filter(line => line.includes('error TS')) });
    const assign = assignScenes[0];
    const recard = recardScenes[0];
    if (!assign || !recard) return simWorldFailure('Required supervisor scenario missing', 'scenario');
    const assignment = await assign.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'assign') });
    if (!assignment.ok) return simWorldFailure(`Assignment scenario failed: ${assignment.reason ?? assignment.diff}`, 'assignment');
    const retry = await recard.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'recard') });
    if (!retry.ok) return simWorldFailure(`Retry scenario failed: ${retry.reason ?? retry.diff}`, 'retry');
    return { ok: true };
  },
}];
