import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const files = [
  'src/ux-sim/sim-world/desktop/VOICE-WITHOUT-A-LOCAL-ENGINE-SAYS-TYPE.ts',
  'src/ux-sim/sim-world/graph/play-shows-a-message-without-sending.ts',
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-43F02ACD6719-PROOF',
  title: 'Both scenario files satisfy the repository type contract',
  async run(ctx) {
    const project = join(ctx.universeRoot, 'tsconfig.json');
    writeFileSync(project, JSON.stringify({ extends: join(root, 'tsconfig.json'),
      compilerOptions: { typeRoots: [join(root, 'node_modules/@types'), join(root, 'node_modules')] },
      include: [], files: files.map(file => join(root, file)) }));
    const result = spawnSync(join(root, 'node_modules/.bin/tsgo'), ['--project', project, '--noEmit', '--pretty', 'false'],
      { cwd: root, encoding: 'utf8', timeout: 120000, maxBuffer: 16 * 1024 * 1024 });
    if (result.error || result.signal || result.status === null)
      return simWorldFailure(`Compiler did not finish: ${result.error?.message ?? result.signal ?? 'unknown'}`);
    const output = result.stdout + result.stderr;
    const diagnostics = output.split(/\r?\n/u).filter(line => /error TS\d+/u.test(line));
    if (result.status !== 0 && diagnostics.length === 0)
      return simWorldFailure(`Compiler failed without diagnostics: ${output}`);
    const globalErrors = diagnostics.filter(line => !/^.+\(\d+,\d+\): error TS\d+/u.test(line));
    if (globalErrors.length > 0)
      return simWorldFailure(`Compiler could not check the project: ${globalErrors.join(' | ')}`);
    for (const file of files) {
      const errors = diagnostics.filter(line => line.startsWith(`${file}(`));
      ctx.recorder.event('scenario.typecheck', { file, errors });
      if (errors.length !== 0) return simWorldFailure(`Expected no diagnostics for ${file}; observed ${errors.join(' | ')}`);
    }
    return { ok: true };
  },
}];
