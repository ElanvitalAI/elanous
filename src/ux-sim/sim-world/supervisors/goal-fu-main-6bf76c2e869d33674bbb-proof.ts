import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const file = 'src/ux-sim/sim-world/supervisors/GOAL-SPOT-READINESS-SWEEP-STARVED-PROOF.sim.test.ts';
const name = 'missing node-pty stays out of pregate and an active relay identified by policy still explains the refusal';
const repair = '  if (deps.tickShort) deps.tickShort = { ...deps.tickShort, max: THINK_CHILDREN, busyMax: THINK_CHILDREN };\n';

function run(fileName: string) {
  const result = Bun.spawnSync([process.execPath, 'test', fileName, '-t', name], { cwd: repo, stdout: 'pipe', stderr: 'pipe' });
  return { exitCode: result.exitCode, output: result.stdout.toString() + result.stderr.toString() };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-6BF76C2E869D33674BBB-PROOF',
  title: 'Named readiness recovery passes and removing the short-share repair turns it red',
  async run(ctx) {
    const fixed = run(file);
    ctx.recorder.event('recovery.fixed', fixed);
    if (fixed.exitCode !== 0 || !/^\s*1 pass\s*$/m.test(fixed.output) || !/^\s*0 fail\s*$/m.test(fixed.output))
      return simWorldFailure('named readiness recovery test did not pass', fixed.output);

    const source = readFileSync(join(repo, file), 'utf8');
    if (source.split(repair).length !== 2) return simWorldFailure('the short-share repair could not be uniquely removed');
    const rootLine = "const repo = resolve(import.meta.dir, '../../../..');";
    if (source.split(rootLine).length !== 2) return simWorldFailure('the test repository root could not be isolated');
    const originalDir = join(repo, 'src/ux-sim/sim-world/supervisors');
    const mutant = source.replace(repair, '').replace(rootLine, `const repo = ${JSON.stringify(repo)};`)
      .replace(/(from\s+['"])(\.{1,2}\/[^'"]+)(['"])/g, (_, prefix, path, suffix) => prefix + resolve(originalDir, path) + suffix);
    const scratch = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'readiness-repair-proof-'));
    try {
      const mutantFile = join(scratch, 'readiness-mutant.test.ts');
      symlinkSync(join(repo, 'node_modules'), join(scratch, 'node_modules'), 'dir');
      writeFileSync(mutantFile, mutant);
      const removed = run(mutantFile);
      ctx.recorder.event('recovery.repair-removed', removed);
      if (removed.exitCode === 0 || !/^\s*1 fail\s*$/m.test(removed.output) ||
          !removed.output.includes(`(fail) ${name}`) || !removed.output.includes('at saturate'))
        return simWorldFailure('removing the repair did not reproduce the named saturation failure', removed.output);
      return { ok: true };
    } finally { rmSync(scratch, { recursive: true, force: true }); }
  },
}];