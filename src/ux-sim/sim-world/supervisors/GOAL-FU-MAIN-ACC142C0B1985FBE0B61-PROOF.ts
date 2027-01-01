// The landed repair isolates this real interleaving test from the user's Git configuration.
// Run the actual test under hostile external configuration, then remove only the isolation
// from a scratch copy and require the named test to fail. No product source is modified.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const testName = 'interleaved linked hooks each check against their own fetched main';
const testFile = 'GOAL-PRE-PUSH-HOOK-MAIN-REF-PROOF.sim.test.ts';
const isolation = "GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1', ";

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-ACC142C0B1985FBE0B61-PROOF',
  title: 'Interleaved linked hooks ignore hostile global Git configuration',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'hook-isolation-'));
    const repo = resolve(import.meta.dir, '../../../..');
    try {
      const globalConfig = join(root, 'global');
      writeFileSync(globalConfig, `[commit]\n\tgpgsign = true\n[gpg]\n\tprogram = ${join(root, 'missing-gpg')}\n`);
      const original = join(repo, 'src/ux-sim/sim-world/supervisors', testFile);
      const source = readFileSync(original, 'utf8');
      // Mutate the interleaving test's environment only, not the unrelated test above it.
      const start = source.indexOf(`test('${testName}'`);
      const at = source.indexOf(isolation, start);
      if (start < 0 || at < 0) return { ok: false, reason: 'E1: isolation repair not found in named test', diff: `Expected named test and isolation; observed test offset ${start}, isolation offset ${at}` };
      const dest = join(root, 'project/src/ux-sim/sim-world/supervisors');
      mkdirSync(dest, { recursive: true });
      symlinkSync(join(repo, 'src/worker'), join(root, 'project/src/worker'), 'dir');
      symlinkSync(join(repo, 'src/ux-sim/sim-world/kernel.ts'), join(dest, '../kernel.ts'));
      symlinkSync(join(repo, 'src/ux-sim/sim-world/supervisors/GOAL-PRE-PUSH-HOOK-MAIN-REF-PROOF.ts'), join(dest, 'GOAL-PRE-PUSH-HOOK-MAIN-REF-PROOF.ts'));
      const mutant = join(dest, testFile);
      writeFileSync(mutant, source.slice(0, at) + source.slice(at + isolation.length));
      const run = (file: string) => {
        const result = spawnSync(process.execPath, ['test', file, '-t', testName], {
          cwd: repo, encoding: 'utf8', timeout: 60_000,
          env: { ...process.env, TMPDIR: root, GIT_CONFIG_GLOBAL: globalConfig, GIT_CONFIG_NOSYSTEM: '1' },
        });
        return { status: result.status, error: result.error?.message ?? '', output: (result.stdout ?? '') + (result.stderr ?? '') };
      };
      const main = run(original);
      ctx.recorder.event('hook-isolation.main', main);
      if (main.status !== 0 || main.error !== '' || !main.output.includes('1 pass') || !main.output.includes('0 fail'))
        return { ok: false, reason: 'C1: named interleaving test did not pass under hostile global configuration', diff: JSON.stringify(main) };
      const disabled = run(mutant);
      ctx.recorder.event('hook-isolation.repair-disabled', disabled);
      if (disabled.status !== 1 || disabled.error !== '' || !disabled.output.includes(`(fail) ${testName}`) || !disabled.output.includes('gpg failed to sign') || !disabled.output.includes('1 fail'))
        return { ok: false, reason: 'E1: disabling Git configuration isolation did not fail the named test', diff: JSON.stringify(disabled) };
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
