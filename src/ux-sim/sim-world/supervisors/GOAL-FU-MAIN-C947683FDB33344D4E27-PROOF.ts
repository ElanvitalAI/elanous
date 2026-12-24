import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const file = 'src/ux-sim/sim-world/supervisors/GOAL-GUARDIAN-FAST-NORMALIZE-PROOF.sim.test.ts';
const name = 'one graph sweep repairs identity and access independently and publishes only verified checks';
const repair = "origin_url: 'https://example.invalid/repo.git', ";

function runTest(path: string) {
  const run = spawnSync(process.execPath, ['test', path, '-t', name], { cwd: repo, encoding: 'utf8', timeout: 60_000, env: { ...process.env, FORCE_COLOR: '0' } });
  return { status: run.status, signal: run.signal, error: run.error?.message, output: `${run.stdout ?? ''}\n${run.stderr ?? ''}` };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-C947683FDB33344D4E27-PROOF',
  title: 'The readiness repair passes and removing the origin fixture reproduces the failure',
  async run(ctx) {
    const sourcePath = join(repo, file), source = readFileSync(sourcePath, 'utf8');
    if (source.split(repair).length !== 2) return simWorldFailure('origin fixture missing or ambiguous', 'Cannot construct the original fixture');
    const dir = mkdtempSync(join(tmpdir(), 'fu-c947-proof-'));
    try {
      const mutant = source.replace(repair, '').replace(/(from\s+['"])(\.{1,2}\/[^'"]+)(['"])/g,
        (_all, prefix: string, path: string, suffix: string) => prefix + resolve(dirname(sourcePath), path) + suffix);
      const copy = join(dir, 'readiness-before.test.ts');
      writeFileSync(copy, mutant);
      const before = runTest(copy);
      if (before.error || before.signal || before.status !== 1 || !before.output.includes(`(fail) ${name}`)
        || !before.output.includes("expect(result.unverified).toEqual(['held'])") || !/^\s*0 pass\s*$/m.test(before.output) || !/^\s*1 fail\s*$/m.test(before.output))
        return simWorldFailure(before.output.slice(-4000), `Removing the repair did not reproduce the named failure: ${before.error ?? before.status}`);
      ctx.recorder.event('old-fixture-red', { pass: 0, fail: 1, name });
      const after = runTest(sourcePath);
      if (after.error || after.signal || after.status !== 0 || !after.output.includes(`(pass) ${name}`)
        || !/^\s*1 pass\s*$/m.test(after.output) || !/^\s*0 fail\s*$/m.test(after.output))
        return simWorldFailure(after.output.slice(-4000), `The named test did not pass: ${after.error ?? after.status}`);
      ctx.recorder.event('named-test-green', { pass: 1, fail: 0, name });
      return { ok: true };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  },
}];
