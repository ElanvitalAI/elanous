import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const files = [
  'src/kit/compute-grant/gen3d-recover.test.ts',
  'src/kit/compute-grant/video-recover.test.ts',
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-C9A7BC4EDF3F-PROOF',
  title: 'Recovery mocks satisfy fetch while preserving 404 refusals',
  async run(ctx) {
    const tests = spawnSync(process.execPath, ['test', ...files], {
      cwd: root, env: { ...process.env, TMPDIR: ctx.universeRoot }, encoding: 'utf8', timeout: 120000,
    });
    const output = tests.stdout + tests.stderr;
    if (tests.error || tests.signal || tests.status !== 0 || !/\b33 pass\b/.test(output) || !/\b0 fail\b/.test(output)) {
      return simWorldFailure(`recovery tests failed: ${tests.error?.message ?? tests.signal ?? output.slice(-4000)}`, 'recovery-tests');
    }
    const project = join(ctx.universeRoot, 'tsconfig.json');
    writeFileSync(project, JSON.stringify({ extends: join(root, 'tsconfig.json'), compilerOptions: { typeRoots: [join(root, 'node_modules/@types'), join(root, 'node_modules')] }, include: [], files: files.map(file => join(root, file)) }));
    const types = spawnSync(join(root, 'node_modules/.bin/tsgo'), ['--project', project, '--noEmit', '--pretty', 'false'], {
      cwd: root, encoding: 'utf8', timeout: 120000, maxBuffer: 16 * 1024 * 1024,
    });
    if (types.error || types.signal || types.status !== 0) {
      return simWorldFailure(`recovery typecheck failed: ${types.error?.message ?? types.signal ?? (types.stdout + types.stderr).slice(0, 4000)}`, 'recovery-typecheck');
    }
    ctx.recorder.event('main-types.recovery', { testFiles: 2, tests: 33, typecheck: 'passed' });
    return { ok: true };
  },
}];
