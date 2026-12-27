import { spawnSync } from 'node:child_process';
import { appendFileSync, copyFileSync, mkdirSync, symlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-56378-PROOF',
  title: 'Landed type proof stays valid on main and later changes',
  async run(ctx) {
    const root = resolve(import.meta.dir, '../../../..');
    const checkout = join(ctx.universeRoot, 'checkout');
    mkdirSync(ctx.universeRoot, { recursive: true });
    const run = (cwd: string, command: string, args: string[]) => {
      const result = spawnSync(command, args, { cwd, encoding: 'utf8', timeout: 300_000, maxBuffer: 8 * 1024 * 1024 });
      if (result.error || result.signal || result.status === null) throw new Error(`${command}: ${result.error?.message ?? result.signal ?? 'unknown'}`);
      return { status: result.status, output: result.stdout + result.stderr };
    };
    const git = (args: string[]) => {
      const result = run(checkout, 'git', ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', ...args]);
      if (result.status !== 0) throw new Error(`git ${args[0]} failed: ${result.output}`);
    };
    const clone = run(root, 'git', ['clone', '--quiet', '--shared', '--no-checkout', root, checkout]);
    if (clone.status !== 0) return { ok: false, diff: `clone failed: ${clone.output}` };
    git(['checkout', '--quiet', '--detach', 'HEAD']);
    symlinkSync(join(root, 'node_modules'), join(checkout, 'node_modules'), 'dir');
    const test = 'test/main-types-b46b0a591348-proof.test.ts';
    copyFileSync(join(root, test), join(checkout, test));
    git(['add', test]);
    git(['commit', '--quiet', '--allow-empty', '-m', 'Synthetic landed main']);
    git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);
    const check = (label: string) => {
      const result = run(checkout, 'bun', ['test', test]);
      ctx.recorder.event('proof.test', { label, status: result.status, output: result.output });
      if (result.status !== 0 || !result.output.includes('0 fail')) throw new Error(`${label}: ${result.output}`);
    };
    check('landed main');
    appendFileSync(join(checkout, 'src/display/coordinator.ts'), '\n// Synthetic unrelated follow-up.\n');
    git(['add', 'src/display/coordinator.ts']);
    git(['commit', '--quiet', '-m', 'Unrelated follow-up']);
    check('subsequent commit');
    return { ok: true };
  },
}];