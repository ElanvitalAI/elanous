import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const testFile = 'src/ux-sim/sim-world/supervisors/GOAL-READINESS-REFRESH-PER-KIND-PROOF.test.ts';
const testName = 'ready spot remains eligible for fleet and gate after 20 minutes of unchanged probes';
const repair = "'origin_url=https://example.invalid/sim.git', ";
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

function runTest(file: string) {
  const run = spawnSync(process.execPath, ['test', file, '-t', testName], { cwd: root, encoding: 'utf8', timeout: 60_000 });
  return { status: run.status, error: run.error, output: `${run.stdout ?? ''}\n${run.stderr ?? ''}` };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-890E932A671AA6525D27-PROOF',
  title: 'Readiness refresh test passes and the missing-origin fixture reproduces the original failure',
  async run(ctx) {
    const sourcePath = join(root, testFile);
    const source = readFileSync(sourcePath, 'utf8');
    if (source.split(repair).length !== 2) return simWorldFailure('repair missing or ambiguous', 'expected exactly one origin fixture');
    // Isolated copy: preserve the original imports, resolving them against the original test directory.
    const mutated = source.replace(repair, '').replace(/(from\s+['"])(\.{1,2}\/[^'"]+)(['"])/g,
      (_all, prefix: string, path: string, suffix: string) => prefix + resolve(dirname(sourcePath), path) + suffix);
    const copy = join(ctx.universeRoot, 'readiness-before.test.ts');
    writeFileSync(copy, mutated);
    const before = runTest(copy);
    if (before.error || before.status !== 1 || !before.output.includes(`(fail) ${testName}`)
      || !before.output.includes('work_tree not passed') || !/\b0 pass\b/.test(before.output) || !/\b1 fail\b/.test(before.output)) {
      return simWorldFailure(before.output.slice(-4000), `mutation did not reproduce the named failure (status ${before.status}, error ${String(before.error)})`);
    }
    ctx.recorder.event('old-fixture-red', { pass: 0, fail: 1 });
    const after = runTest(sourcePath);
    if (after.error || after.status !== 0 || !/\b1 pass\b/.test(after.output) || !/\b0 fail\b/.test(after.output)) {
      return simWorldFailure(after.output.slice(-4000), `named test did not pass (status ${after.status}, error ${String(after.error)})`);
    }
    ctx.recorder.event('named-test-green', { pass: 1, fail: 0 });
    return { ok: true };
  },
}];
