import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-C304E9CB763A-PROOF',
  title: 'Wait reason regression compiles under ES2022',
  async run(ctx) {
    const result = spawnSync(process.execPath, [
      resolve(root, 'node_modules/typescript/bin/tsc'), '--noEmit', '--skipLibCheck', '--strict',
      '--target', 'es2022', '--module', 'preserve', '--moduleResolution', 'bundler',
      '--types', 'bun-types', '--typeRoots', `${resolve(root, 'node_modules/@types')},${resolve(root, 'node_modules')}`,
      resolve(root, 'scripts/ratchets/wait-lines-reason.test.ts'),
    ], { cwd: ctx.universeRoot, encoding: 'utf8', timeout: 30_000 });
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
    ctx.recorder.event('focused-typescript', { status: result.status, output, error: result.error?.message ?? null });
    return result.status === 0 && output === '' && !result.error
      ? { ok: true }
      : { ok: false, reason: 'focused TypeScript compilation must succeed without diagnostics', diff: `exit=${result.status} error=${result.error?.message ?? 'none'}\n${output}` };
  },
}];
