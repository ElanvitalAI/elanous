import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldScenarios as directorScenarios } from '../desktop/atelier-storyboard-director-p2.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const target = 'src/ux-sim/sim-world/desktop/atelier-storyboard-director-p2.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-CA9398E8A606330FDD689FF0-PROOF',
  title: 'Storyboard director scenario has a required title',
  async run(ctx) {
    const title = directorScenarios[0]?.title;
    if (title !== 'Storyboard director validates and retries generated shotlists') {
      return simWorldFailure(`unexpected scenario title: ${String(title)}`, 'title-missing');
    }
    const project = join(ctx.universeRoot, 'tsconfig-director-proof.json');
    writeFileSync(project, JSON.stringify({
      extends: join(root, 'tsconfig.json'),
      compilerOptions: { typeRoots: [join(root, 'node_modules/@types'), join(root, 'node_modules')] },
      include: [], files: [join(root, target)],
    }));
    const result = spawnSync(join(root, 'node_modules/.bin/tsgo'), ['--project', project, '--noEmit', '--pretty', 'false'], {
      cwd: root, encoding: 'utf8', timeout: 120000, maxBuffer: 16 * 1024 * 1024,
    });
    if (result.error || result.signal || result.status === null) {
      return simWorldFailure(`compiler did not complete: ${result.error?.message ?? result.signal ?? 'unknown'}`, 'compiler-failed');
    }
    const output = result.stdout + result.stderr;
    const diagnostics = output.split(/\r?\n/u).filter(line => line.startsWith(`${target}(`) && line.includes('error TS'));
    ctx.recorder.event('director.typecheck', { status: result.status, diagnostics });
    if (diagnostics.length || (result.status !== 0 && !output.includes('error TS'))) {
      return simWorldFailure(`director typecheck failed: ${diagnostics.join(' | ') || output}`, 'director-typecheck-failed');
    }
    ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0, calls: 1 });
    return { ok: true };
  },
}];
