import { spawnSync } from 'node:child_process';
import { mkdirSync, renameSync, symlinkSync, appendFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OPEN-FINDINGS-CLOSED-MAIN-TYPES-B46B0A591348',
  title: 'The landed type proof survives main moving and later changes',
  async run(ctx) {
    const root = resolve(import.meta.dir, '../../../..');
    const checkout = join(ctx.universeRoot, 'checkout');
    mkdirSync(ctx.universeRoot, { recursive: true });
    const run = (cwd: string, command: string, args: string[]) => {
      const result = spawnSync(command, args, { cwd, encoding: 'utf8', timeout: 600_000, maxBuffer: 8 * 1024 * 1024,
        env: { ...process.env, MAIN_TYPES_B46_POST_MERGE_NESTED: '1' } });
      if (result.error || result.signal || result.status === null) throw new Error(`${command}: ${result.error?.message ?? result.signal ?? 'unknown'}`);
      return { status: result.status, output: result.stdout + result.stderr };
    };
    const git = (cwd: string, args: string[]) => {
      const result = run(cwd, 'git', ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', ...args]);
      if (result.status !== 0) throw new Error(`git ${args[0]}: ${result.output}`);
    };
    git(root, ['clone', '--quiet', '--shared', root, checkout]);
    git(checkout, ['checkout', '--quiet', '--detach', 'HEAD']);
    git(checkout, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
    symlinkSync(join(root, 'node_modules'), join(checkout, 'node_modules'), 'dir');
    const proof = 'test/main-types-b46b0a591348-proof.test.ts';
    const check = (label: string) => {
      const result = run(checkout, 'bun', ['test', proof]);
      ctx.recorder.event('proof.test', { label, ...result });
      if (result.status !== 0 || !result.output.includes('0 fail')) throw new Error(`${label}: ${result.output}`);
    };
    check('landed main');
    appendFileSync(join(checkout, 'src/display/coordinator.ts'), '\n// Unrelated follow-up.\n');
    git(checkout, ['add', 'src/display/coordinator.ts']);
    git(checkout, ['commit', '--quiet', '-m', 'Unrelated follow-up']);
    check('subsequent commit');
    // A missing input must not be mistaken for a passing proof.
    renameSync(join(checkout, proof), join(checkout, `${proof}.missing`));
    const missing = run(checkout, 'bun', ['test', proof]);
    ctx.recorder.event('proof.missing', missing);
    if (missing.status === 0 || !missing.output.includes('filters did not match any test files')) throw new Error(`missing proof was not refused: ${missing.output}`);
    return { ok: true };
  },
}];
