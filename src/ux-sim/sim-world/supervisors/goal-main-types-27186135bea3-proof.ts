// Compile the actual start-only scene under the repository settings, then run its review loop.
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldScenarios as reviewerScenes } from './reviewer-zero-results-start-only.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const target = 'src/ux-sim/sim-world/supervisors/reviewer-zero-results-start-only.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-27186135BEA3-PROOF',
  title: 'Reviewer start-only scene typechecks and runs',
  async run(ctx) {
    const project = join(ctx.universeRoot, 'reviewer-typecheck.json');
    writeFileSync(project, JSON.stringify({
      extends: join(root, 'tsconfig.json'),
      compilerOptions: { typeRoots: [join(root, 'node_modules/@types'), join(root, 'node_modules')] },
      include: [],
      files: [join(root, target)],
    }));
    const result = spawnSync(join(root, 'node_modules/.bin/tsgo'), ['--project', project, '--noEmit', '--pretty', 'false'], {
      cwd: root, encoding: 'utf8', timeout: 120000, maxBuffer: 16 * 1024 * 1024,
    });
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
    const diagnostics = output.split(/\r?\n/u).filter(line => line.includes('error TS'));
    const targetErrors = diagnostics.filter(line => line.includes(`${target}(`));
    ctx.recorder.event('reviewer-start-only.typecheck', { status: result.status, targetErrors, diagnostics: diagnostics.length });
    if (result.error || result.signal || result.status === null || (result.status !== 0 && result.status !== 1 && result.status !== 2)) {
      return simWorldFailure('compiler did not complete', `${result.error?.message ?? result.signal ?? result.status}\n${output}`);
    }
    if (result.status !== 0 && diagnostics.length === 0) {
      return simWorldFailure('compiler failed without diagnostics', output);
    }
    if (targetErrors.length !== 0) {
      return simWorldFailure('reviewer start-only scene has type errors', targetErrors.join('\n'));
    }
    const scene = reviewerScenes.find(row => row.id === 'REVIEWER-ZERO-RESULTS-START-ONLY');
    if (!scene) return simWorldFailure('reviewer start-only scene missing', 'scene not registered');
    const outcome = await scene.run(ctx);
    if (!outcome.ok) return outcome;
    return { ok: true };
  },
}];
