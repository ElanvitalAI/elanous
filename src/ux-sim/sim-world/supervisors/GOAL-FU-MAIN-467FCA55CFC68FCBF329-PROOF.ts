import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const baseline = '4c81dc6139375e78f8a590bd9e459bd7bd6eb044';
const file = 'src/cli/sim-cli.test.ts';
const name = 'runs the introduced-three release failure through the registered CLI and real gate-triage node';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-467FCA55CFC68FCBF329-PROOF',
  title: 'Release simulation CLI regression fails before and passes after the repair',
  async run(ctx) {
    const dir = mkdtempSync(join(tmpdir(), 'sim-cli-recovery-proof-'));
    try {
      const clone = spawnSync('git', ['clone', '--quiet', '--shared', '--no-hardlinks', root, dir], { encoding: 'utf8', timeout: 120_000 });
      if (clone.status !== 0) return { ok: false, diff: `Clone failed: ${clone.stderr || clone.error?.message}` };
      symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'), 'dir');
      const run = () => spawnSync('bun', ['test', file, '--test-name-pattern', name], { cwd: dir, encoding: 'utf8', timeout: 120_000 });
      const green = run();
      const greenOutput = green.stdout + green.stderr;
      if (green.status !== 0 || !/\b1 pass\b/.test(greenOutput) || !/\b0 fail\b/.test(greenOutput))
        return { ok: false, diff: `Repaired test failed: ${greenOutput} ${green.error?.message ?? ''}` };
      const original = spawnSync('git', ['show', `${baseline}:${file}`], { cwd: dir, encoding: 'utf8', timeout: 30_000 });
      if (original.status !== 0) return { ok: false, diff: `Baseline read failed: ${original.stderr || original.error?.message}` };
      writeFileSync(join(dir, file), original.stdout);
      const red = run();
      const redOutput = red.stdout + red.stderr;
      if (red.status !== 1 || !redOutput.includes(name) || !redOutput.includes('traffic-failed-restore')
        || !/\b0 pass\b/.test(redOutput) || !/\b1 fail\b/.test(redOutput))
        return { ok: false, diff: `Baseline did not reproduce the named failure: ${redOutput} ${red.error?.message ?? ''}` };
      ctx.recorder.event('sim-cli-recovery.proof', { baseline, file, greenStatus: green.status, redStatus: red.status });
      return { ok: true };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
}];
