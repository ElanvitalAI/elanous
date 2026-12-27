import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { simWorldScenarios as closeScenes } from './failure-close-waits-for-conductor.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-53E30D1D7E27-PROOF',
  title: 'Failure close scene compiles and executes',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const target = 'src/ux-sim/sim-world/supervisors/failure-close-waits-for-conductor.ts';
    const result = spawnSync(resolve(repo, 'node_modules/.bin/tsgo'), ['--ignoreConfig', '--noEmit', '--strict', '--skipLibCheck', '--target', 'es2022', '--module', 'esnext', '--moduleResolution', 'bundler', '--types', 'bun-types', target], { cwd: repo, encoding: 'utf8', timeout: 120000 });
    if (result.error || result.signal || ![0, 1, 2].includes(result.status ?? -1)) return simWorldFailure(`compiler unavailable: ${result.error ?? result.signal ?? result.status} ${result.stderr}`);
    const lines = result.stdout.split('\n').filter(Boolean);
    if (result.status !== 0 && !lines.some(line => /error TS\d+:/u.test(line))) return simWorldFailure(`unreadable compiler output: ${result.stdout} ${result.stderr}`);
    const errors = lines.filter(line => line.startsWith(`${target}(`));
    ctx.recorder.event('target-type-diagnostics', { expected: 0, observed: errors.length, errors });
    if (errors.length !== 0) return simWorldFailure(errors.join('\n'), 'failure close scene has type errors');
    const scene = closeScenes[0];
    if (!scene) return simWorldFailure('failure close scene is missing');
    const outcome = await scene.run(ctx);
    ctx.recorder.event('failure-close-outcome', { expected: true, observed: outcome.ok });
    if (!outcome.ok) return outcome;
    return { ok: true };
  },
}];
