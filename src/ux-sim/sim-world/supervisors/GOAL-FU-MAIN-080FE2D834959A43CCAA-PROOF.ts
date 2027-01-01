import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const testFile = 'src/ux-sim/sim-world/supervisors/GOAL-WIN-HOST-READINESS-PS51-PROOF.sim.test.ts';
const sceneFile = 'src/ux-sim/sim-world/supervisors/GOAL-WIN-HOST-READINESS-PS51-PROOF.ts';
const windowsFile = 'src/kit/host-readiness/windows.ts';

function replaceOnce(file: string, before: string, after: string) {
  const source = readFileSync(file, 'utf8');
  if (source.split(before).length !== 2) throw new Error(`Mutation anchor missing or ambiguous: ${file}`);
  writeFileSync(file, source.replace(before, after));
}

// Copy the changed paths; everything else remains a read-only link into this checkout.
function makeMutant(dest: string, mutation: 'original' | 'followup') {
  const copies = new Set([testFile, sceneFile, windowsFile, 'src/kit/host-readiness/index.ts', 'src/kit/host-readiness/live.ts']);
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
  if (mutation === 'followup') {
    // #56947 repaired the later Windows PTY judgment; this is not part of #55288.
    replaceOnce(join(dest, 'src/kit/host-readiness/index.ts'), "if (probe.pty_spawn !== undefined) checks.push({ ...r('pty_spawn', probe.pty_spawn === 'ok', probe.pty_spawn || 'unmeasured'), required: true });", '');
    return;
  }
  const file = join(dest, windowsFile);
  const source = readFileSync(file, 'utf8');
  const start = source.indexOf("$pty='failed'\n$node=Tool node\n");
  const end = source.indexOf('Emit pty_spawn $pty\n', start);
  if (start < 0 || end < 0) throw new Error('Windows PTY probe mutation anchor missing');
  writeFileSync(file, source.slice(0, start) + source.slice(end + 'Emit pty_spawn $pty\n'.length));
  replaceOnce(join(dest, sceneFile), "agy: 'ok', pty_spawn: 'ok', defender:", "agy: 'ok', defender:");
}

function runTest(cwd: string, name?: string) {
  const args = ['test', '--timeout', '30000', ...(name ? ['--test-name-pattern', `^${name}$`] : []), testFile];
  const result = spawnSync(process.execPath, args, { cwd, encoding: 'utf8', timeout: 90_000, env: { ...process.env, FORCE_COLOR: '0' } });
  return { status: result.status, error: result.error?.message ?? null, signal: result.signal, output: `${result.stdout ?? ''}\n${result.stderr ?? ''}` };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-080FE2D834959A43CCAA-PROOF',
  title: 'Windows readiness repair restores the named hazard test',
  async run(ctx) {
    const current = runTest(root);
    if (current.status !== 0 || current.error || current.signal || !/^\s*4 pass\s*$/m.test(current.output) || !/^\s*0 fail\s*$/m.test(current.output))
      return simWorldFailure(current.output.slice(-6000), 'The current Windows readiness test did not pass');
    const mutantRoot = join(ctx.universeRoot, 'without-pty-repair');
    makeMutant(mutantRoot, 'original');
    const mutant = runTest(mutantRoot, 'GOAL-WIN-HOST-READINESS-PS51-PROOF');
    if (mutant.status !== 1 || mutant.error || mutant.signal || !/^\s*[1-9]\d* fail\s*$/m.test(mutant.output) || !mutant.output.includes('(fail) GOAL-WIN-HOST-READINESS-PS51-PROOF '))
      return simWorldFailure(mutant.output.slice(-6000), 'Disabling the original PTY probe and fixture did not restore the baseline failure');
    const followupRoot = join(ctx.universeRoot, 'without-followup-judgment');
    makeMutant(followupRoot, 'followup');
    const followup = runTest(followupRoot, 'WIN-READINESS-HAZARDS');
    if (followup.status !== 1 || followup.error || followup.signal || !/^\s*0 pass\s*$/m.test(followup.output) || !/^\s*1 fail\s*$/m.test(followup.output) || !followup.output.includes('(fail) WIN-READINESS-HAZARDS '))
      return simWorldFailure(followup.output.slice(-6000), 'Disabling the later Windows PTY judgment did not restore WIN-READINESS-HAZARDS');
    ctx.recorder.event('windows-readiness-recovery', { test: testFile, current: '4 pass / 0 fail', originalMutation: 'baseline failed', followupMutation: 'WIN-READINESS-HAZARDS failed' });
    return { ok: true };
  },
}];
