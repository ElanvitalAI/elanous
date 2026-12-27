// Reproduction: failure-inbox identity 0C5902435B51D1C0B383-119 maps to the edge-path test below.
// Run its real release version entry point in its fake git universes, under the sim's isolated root.
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = join(dirname(fileURLToPath(import.meta.url)), '../../../..');
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-0E84F1BC9BE75C438B8A',
  title: 'RECOVERY release version edge-path test',
  async run(ctx) {
    const result = spawnSync('bun', ['test', 'scripts/release-loop/version-dev-bump-e4-sim.test.ts'], {
      cwd: repo, env: { ...process.env, TMPDIR: ctx.universeRoot }, encoding: 'utf8', timeout: 60000,
    });
    const output = result.stdout + result.stderr;
    ctx.recorder.event('focused-test', { status: result.status, output });
    if (result.status !== 0 || !output.includes('2 pass') || !output.includes('0 fail') ||
        !output.includes('Ran 2 tests across 1 file.')) {
      return simWorldFailure(`focused test failed: ${output}`, 'recovery test did not pass');
    }
    return { ok: true };
  },
}];
