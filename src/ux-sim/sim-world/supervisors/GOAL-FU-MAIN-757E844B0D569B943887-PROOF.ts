import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'GOAL-FU-MAIN-757E844B0D569B943887-PROOF';
const root = resolve(import.meta.dir, '../../../..');
const testFile = 'src/ux-sim/sim-world/supervisors/GOAL-WIN-HOST-READINESS-PS51-PROOF.sim.test.ts';
const sceneFile = 'src/ux-sim/sim-world/supervisors/GOAL-WIN-HOST-READINESS-PS51-PROOF.ts';
const product = 'src/kit/host-readiness/index.ts';
const fixed = "if (probe.pty_spawn !== undefined) checks.push({ ...r('pty_spawn', probe.pty_spawn === 'ok', probe.pty_spawn || 'unmeasured'), required: true });";
const old = "";

// Mirror only the paths needed to substitute the product file. All other files are read-only links.
function makeMutant(dest: string): void {
  const copies = new Set([testFile, sceneFile, product, 'src/kit/host-readiness/live.ts']);
  const dirs = new Set(['', ...[...copies].flatMap(file => {
    const parts = file.split('/'); parts.pop();
    return parts.map((_, i) => parts.slice(0, i + 1).join('/'));
  })]);
  for (const dir of dirs) {
    mkdirSync(join(dest, dir), { recursive: true });
    for (const name of readdirSync(join(root, dir))) {
      const rel = dir ? `${dir}/${name}` : name;
      if (dirs.has(rel)) continue;
      if (copies.has(rel)) copyFileSync(join(root, rel), join(dest, rel));
      else symlinkSync(join(root, rel), join(dest, rel));
    }
  }
  const file = join(dest, product);
  const source = readFileSync(file, 'utf8');
  if (source.split(fixed).length !== 2) throw new Error('Expected exactly one fixed PTY condition');
  writeFileSync(file, source.replace(fixed, old));
}

function runTest(cwd: string) {
  const result = spawnSync(process.execPath, ['test', testFile], { cwd, encoding: 'utf8', timeout: 60_000, env: { ...process.env, FORCE_COLOR: '0' } });
  return { status: result.status, error: result.error?.message ?? null, signal: result.signal, output: `${result.stdout ?? ''}\n${result.stderr ?? ''}` };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'Recovery proof: removing the Windows readiness repair restores the named failure',
  async run(ctx) {
    const mutantRoot = join(ctx.universeRoot, 'without-repair');
    makeMutant(mutantRoot);
    const before = runTest(mutantRoot);
    if (before.status !== 1 || before.error || before.signal || !/^\s*3 pass\s*$/m.test(before.output) || !/^\s*1 fail\s*$/m.test(before.output)
      || !before.output.includes('(fail) WIN-READINESS-HAZARDS '))
      return simWorldFailure(before.output.slice(-6000), 'Repair removal did not reproduce the named failure');
    const after = runTest(root);
    if (after.status !== 0 || after.error || after.signal || !/^\s*4 pass\s*$/m.test(after.output) || !/^\s*0 fail\s*$/m.test(after.output))
      return simWorldFailure(after.output.slice(-6000), 'Repaired checkout did not pass the recorded test');
    ctx.recorder.event('recovery.test', { file: testFile, before: '3 pass / 1 fail', after: '4 pass / 0 fail' });
    return { ok: true };
  },
}];
