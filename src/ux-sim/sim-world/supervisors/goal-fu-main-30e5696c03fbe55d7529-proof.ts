import { spawnSync } from 'node:child_process';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const file = 'src/loops/throughput-controller-live.land-repair-40408.test.ts';
const name = 'LAND-REPAIR-40408-EDGE: live snapshot does not apply an old-head verdict or infer a missing verdict';
const base = 'ba447d7f11ea12a6e91f1342d4a824e028faf8cd';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-30E5696C03FBE55D7529-PROOF',
  title: 'Run the repaired check and its isolated main-baseline counterexample',
  async run(ctx) {
    const run = (testFile: string) => {
      const r = spawnSync('bun', ['test', testFile, '-t', name], { cwd: repo, encoding: 'utf8', timeout: 60000, env: process.env });
      return { status: r.status, error: r.error?.message, output: `${r.stdout ?? ''}\n${r.stderr ?? ''}` };
    };
    const repaired = run(file);
    if (repaired.error || repaired.status !== 0 || !/\b1 pass\b/.test(repaired.output) || !/\b0 fail\b/.test(repaired.output))
      return simWorldFailure('repaired named test did not pass', JSON.stringify(repaired));
    const original = spawnSync('git', ['show', `${base}:${file}`], { cwd: repo, encoding: 'utf8', timeout: 30000, env: process.env });
    if (original.error || original.status !== 0 || !original.stdout) return simWorldFailure('baseline test unavailable', original.stderr || original.error?.message || 'empty baseline');
    const scratch = join(ctx.universeRoot, 'baseline', 'src');
    mkdirSync(join(scratch, 'loops'), { recursive: true });
    for (const dir of ['release-loop', 'ops-dashboard', 'storage']) symlinkSync(join(repo, 'src', dir), join(scratch, dir), 'dir');
    symlinkSync(join(repo, 'src/loops/throughput-controller-live.ts'), join(scratch, 'loops/throughput-controller-live.ts'));
    const baselineFile = join(scratch, 'loops/throughput-controller-live.land-repair-40408.test.ts');
    writeFileSync(baselineFile, original.stdout);
    const before = run(baselineFile);
    if (before.error || before.status === 0 || !/\b1 fail\b/.test(before.output) || !before.output.includes('TESTS-NEVER-CALL-GITHUB'))
      return simWorldFailure('baseline regression not observed', JSON.stringify(before));
    ctx.recorder.event('fu-main-30e5696c-proof', { baseline: base, baselineFailed: true, candidatePassed: true, mainAfterRepair: 'not-measured' });
    return { ok: true };
  },
}];
