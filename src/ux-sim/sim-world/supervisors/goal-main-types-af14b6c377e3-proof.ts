import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { writeFileSync } from 'node:fs';
import { releaseSteps } from '../../../release-loop/release-graph-exec.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-AF14B6C377E3-PROOF',
  title: 'Cut planning accepts and uses a worktree path',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'repo');
    const worktree = join(ctx.universeRoot, 'cut');
    const steps = releaseSteps('0.4.99', {
      rehearsalAt: '2026-12-24T13:00:00.000Z', cutAt: '2026-12-24T19:00:00.000Z', publishAt: '2026-12-24T21:00:00.000Z',
    }, { notesFile: join(ctx.universeRoot, 'notes.md'), prepDir: join(ctx.universeRoot, 'prep') }, { repo, worktree });
    const cut = steps.find(step => step.id === 'cut');
    if (!cut?.cmd?.includes(`git worktree add --detach ${worktree} origin/main`)) {
      return simWorldFailure('cut command did not use the requested worktree', 'wrong-cut-worktree');
    }
    const project = join(ctx.universeRoot, 'tsconfig.json');
    writeFileSync(project, JSON.stringify({ extends: join(root, 'tsconfig.json'), compilerOptions: { typeRoots: [join(root, 'node_modules/@types'), join(root, 'node_modules')] }, include: [], files: [join(root, 'src/release-loop/cut-commit.test.ts')] }));
    const result = spawnSync(join(root, 'node_modules/.bin/tsgo'), ['--project', project, '--noEmit', '--pretty', 'false'], { cwd: root, encoding: 'utf8', timeout: 120000, maxBuffer: 16 * 1024 * 1024 });
    if (result.error || result.signal || result.status !== 0) return simWorldFailure(`typecheck failed: ${result.error?.message ?? result.signal ?? (result.stdout + result.stderr).slice(0, 3000)}`, 'cut-commit-typecheck');
    ctx.recorder.event('main-types.typecheck', { status: result.status, file: 'src/release-loop/cut-commit.test.ts' });
    return { ok: true };
  },
}];
