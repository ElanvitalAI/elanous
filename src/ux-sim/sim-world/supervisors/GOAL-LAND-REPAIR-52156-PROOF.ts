import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const repo = join(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-52156-PROOF',
  title: 'Streamed WSL setup and installed backup resolve host layout',
  async run({ recorder }) {
    const files = ['scripts/fleet/wsl-node-setup.test.ts', 'scripts/hq-survival-backup-graph.test.ts', 'src/hq/fence-wrapper.test.ts'];
    const run = spawnSync('bun', ['test', ...files], { cwd: repo, env: { ...process.env }, encoding: 'utf8', timeout: 180_000 });
    recorder.event('layout.entrypoints', { files, status: run.status, signal: run.signal });
    return run.status === 0
      ? { ok: true }
      : { ok: false, diff: `status=${run.status} signal=${run.signal}\n${run.error && 'code' in run.error ? String(run.error.code) : ''} ${run.error?.message ?? ''}\n${run.stdout ?? ''}\n${run.stderr ?? ''}`, reason: 'entrypoint regression tests failed or could not run' };
  },
}];
