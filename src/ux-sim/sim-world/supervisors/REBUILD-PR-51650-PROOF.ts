import { spawnSync } from 'node:child_process';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import type { SimWorldScenario } from '../types.js';
import { isOperationalEnv } from '../../operational-env.js';
import { simKitDefaultParent } from '../../simkit/run.js';

const repo = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-51650-PROOF',
  title: 'Guardian simulation avoids a protected temporary directory and fails closed without a safe fallback',
  async run(ctx) {
    mkdirSync(ctx.universeRoot, { recursive: true });
    const root = mkdtempSync(join(ctx.universeRoot, 'guardian-temp-proof-'));
    const protectedTemp = join(root, 'protected');
    const home = join(root, 'home');
    mkdirSync(protectedTemp);
    mkdirSync(home);
    // The blocked case protects the entire system temp tree, including the scene universe.
    const alternateState = mkdtempSync(join(process.platform === 'linux' ? '/dev/shm' : homedir(), 'guardian-state-'));
    const failures: string[] = [];
    try {
      const typecheck = spawnSync(resolve(repo, 'node_modules/.bin/tsgo'), [
        '--ignoreConfig', '--noEmit', '--target', 'ES2022', '--module', 'ESNext',
        '--moduleResolution', 'bundler', '--strict', '--skipLibCheck', '--esModuleInterop',
        '--types', 'bun-types', 'src/ux-sim/sim-world/supervisors/REBUILD-PR-51650-PROOF.ts',
      ], { cwd: repo, encoding: 'utf8', timeout: 240_000, env: { ...process.env, GOMAXPROCS: '2', GOMEMLIMIT: '768MiB' } });
      if (typecheck.status !== 0) failures.push(`focused typecheck failed: ${typecheck.stdout}\n${typecheck.stderr}\n${typecheck.error?.message ?? ''}`);
      const env = { ...process.env };
      for (const key of Object.keys(env)) if (key.startsWith('ELANOUS_') || isOperationalEnv(key)) delete env[key];
      delete env.TMPDIR;
      delete env.TMP;
      delete env.TEMP;
      const system = spawnSync(process.execPath, ['-e', "process.stdout.write(require('node:os').tmpdir())"], { cwd: repo, env, encoding: 'utf8', timeout: 30_000 });
      if (system.status !== 0 || !system.stdout.trim()) return { ok: false, diff: `system temp probe failed: ${system.stderr}` };
      const invoke = (roots: string, stateDir = ctx.universeRoot) => spawnElanousSync(['sim', 'run',
        'guardian/IMMUNE-GUARDIAN-HOST-FACTS-FRESH', '--cell', 'IMMUNE-GUARDIAN-HOST-FACTS-FRESH', '--seeds', '1', '--json'], {
        cwd: repo, stateDir, env: { ...env, HOME: home, TMPDIR: protectedTemp, ELANOUS_TEST_GUARD_EXTRA_OPS_ROOTS: roots }, encoding: 'utf8', timeout: 120_000,
      });
      const previousRoots = process.env.ELANOUS_TEST_GUARD_EXTRA_OPS_ROOTS;
      process.env.ELANOUS_TEST_GUARD_EXTRA_OPS_ROOTS = protectedTemp;
      try {
        const parent = simKitDefaultParent(protectedTemp, 'simkit');
        if (parent !== join(homedir(), '.cache', 'simkit')) failures.push(`protected default parent: expected home cache, got ${parent}`);
      } finally {
        if (previousRoots === undefined) delete process.env.ELANOUS_TEST_GUARD_EXTRA_OPS_ROOTS;
        else process.env.ELANOUS_TEST_GUARD_EXTRA_OPS_ROOTS = previousRoots;
      }
      const success = invoke(protectedTemp);
      if (success.status !== 0) failures.push(`protected TMPDIR: expected success, got ${success.status}: ${success.stderr} ${success.stdout}`);
      let receipt: { verdict?: string; runs?: Array<{ scene?: string; ok?: boolean }> } | undefined;
      try { receipt = JSON.parse(String(success.stdout)); } catch { failures.push(`expected JSON receipt: ${success.stdout}`); }
      if (receipt?.verdict !== 'green' || receipt.runs?.length !== 1 || receipt.runs[0]?.scene !== 'IMMUNE-GUARDIAN-HOST-FACTS-FRESH' || !receipt.runs[0]?.ok) {
        failures.push(`expected one green guardian scene, got ${success.stdout}`);
      }
      const blocked = invoke([protectedTemp, system.stdout.trim()].join(delimiter), alternateState);
      if (blocked.status !== 2 || !String(blocked.stderr).includes('no safe temporary directory outside the operational instance')) {
        failures.push(`protected fallback: expected exit 2 and safe temp error, got ${blocked.status}: ${blocked.stderr} ${blocked.stdout}`);
      }
      ctx.recorder.event('guardian.protected-temp-proof', { successStatus: success.status, receipt, blockedStatus: blocked.status, blockedError: blocked.stderr });
    } catch (error) {
      failures.push(`guardian temp proof failed: ${String(error)}`);
    } finally { rmSync(root, { recursive: true, force: true }); rmSync(alternateState, { recursive: true, force: true }); }
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}];
