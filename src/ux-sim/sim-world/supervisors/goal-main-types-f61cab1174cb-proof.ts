// The reported persisted-session argument must satisfy the real guest API and still collect results.
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldScenarios as collection } from './goal-main-types-655103a0b131-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-F61CAB1174CB-PROOF',
  title: 'Office guest session identities typecheck and collect results',
  async run(ctx) {
    const project = join(ctx.universeRoot, 'office-typecheck.json');
    writeFileSync(project, JSON.stringify({
      extends: join(root, 'tsconfig.json'),
      compilerOptions: { typeRoots: [join(root, 'node_modules/@types'), join(root, 'node_modules')] },
      include: [],
      files: [join(root, 'src/rtcu/office-parallels-host.ts')],
    }));
    const result = spawnSync(join(root, 'node_modules/.bin/tsgo'), ['--project', project, '--noEmit', '--pretty', 'false'], {
      cwd: root, encoding: 'utf8',
      // source: 내부 문서 `SIMKIT`
      timeout: 120_000,
    });
    if (result.error || result.signal || result.status !== 0) {
      return simWorldFailure(`Office typecheck failed: ${result.error?.message ?? result.signal ?? (result.stdout + result.stderr)}`);
    }
    const scene = collection[0];
    if (!scene) return simWorldFailure('Office collection scene is missing');
    const observed = await scene.run(ctx);
    if (!observed.ok) return simWorldFailure(`Office collection failed: ${observed.diff ?? 'unknown failure'}`);
    ctx.recorder.event('office.typecheck', { status: result.status, file: 'src/rtcu/office-parallels-host.ts' });
    return { ok: true };
  },
}];
