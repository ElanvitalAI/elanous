import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { simWorldScenarios as nativeScenarios } from '../desktop/win-mission-native.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-62663-PROOF',
  title: 'Windows mission scenarios run through the native driver',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'land-repair-62663-'));
    try {
      const preload = join(root, 'slow-fixture.js');
      writeFileSync(preload, `const spawn = Bun.spawnSync;\nBun.spawnSync = (options, ...rest) => {\n  if (Array.isArray(options?.cmd) && options.cmd.includes('--fixture')) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3100);\n  return spawn(options, ...rest);\n};\n`);
      const repo = resolve(import.meta.dir, '../../../..');
      const test = join(repo, 'src/ux-sim/sim-world/desktop/win-mission-native.sim.test.ts');
      const result = spawnSync(process.execPath, ['test', '--preload', preload, test], {
        cwd: repo, encoding: 'utf8', timeout: 90_000,
      });
      if (result.error || result.signal || result.status !== 0) {
        return simWorldFailure(`Delayed native mission test failed: ${(result.error?.message ?? result.signal ?? result.stderr ?? 'unknown').slice(0, 1500)}`, 'delayed-test-failed');
      }
      if (!/1 pass\b/.test(result.stdout + result.stderr)) {
        return simWorldFailure('Delayed native mission test returned no passing test result', 'delayed-test-no-result');
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
    for (const scenario of nativeScenarios) {
      const result = await scenario.run(ctx);
      if (!result.ok) return simWorldFailure(`Native mission scenario ${scenario.id} failed`, 'native-mission-failed');
    }
    return { ok: true };
  },
}];
