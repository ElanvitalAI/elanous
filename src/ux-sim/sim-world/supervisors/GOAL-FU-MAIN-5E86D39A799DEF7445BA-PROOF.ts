import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const stalePath = 'test/pregate-light-ratchet-parity.test.ts';
const canonicalFile = 'scripts/ratchets/always-ratchets.test.ts';
const testName = 'PREGATE-LIGHT-RATCHET-PARITY — single always-ratchets definition > both pregate.py and enqueue-ratchet-remote.sh consume the shared definition and pass syntax/unit tests';
const testPattern = 'both pregate\\.py and enqueue-ratchet-remote\\.sh consume the shared definition and pass syntax/unit tests$';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-5E86D39A799DEF7445BA-PROOF',
  title: 'Recovery: run the named PREGATE-LIGHT-RATCHET-PARITY test in its canonical file on this checkout',
  async run(ctx) {
    // This scene checks the current checkout; test/pregate-light-ratchet-parity.test.ts does not exist on main,
    // and the named test in scripts/ratchets/always-ratchets.test.ts was already green on origin/main.
    if (existsSync(resolve(REPO_ROOT, stalePath))) {
      return simWorldFailure(`${stalePath} unexpectedly exists in checkout`, 'stale recorded path exists');
    }
    const run = spawnSync(process.execPath, ['test', canonicalFile, '-t', testPattern], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: 60_000,
    });
    const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
    if (run.error || run.status !== 0 || !/\b1 pass\b/.test(output) || !/\b0 fail\b/.test(output)) {
      return simWorldFailure(`exit=${run.status} error=${String(run.error)}\n${output.slice(-4000)}`, 'named test did not pass exactly once');
    }
    ctx.recorder.event('named-test-green', { stalePath, file: canonicalFile, test: testName, pass: 1, fail: 0 });
    return { ok: true };
  },
}];
