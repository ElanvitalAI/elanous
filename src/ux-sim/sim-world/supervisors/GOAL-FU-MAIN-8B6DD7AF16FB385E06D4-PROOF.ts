import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const base = '0827da71af3765d6c4da67cd038bb2c656655263';
const name = 'GOAL-FAIL-STRUCT-C35CE8F5C1AD3ED99E0C-797-PROOF';
const testName = 'repeated bundle observations preserve capacity and only real repeats promote';
const directory = 'src/ux-sim/sim-world/supervisors';
const repo = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-8B6DD7AF16FB385E06D4-PROOF',
  title: 'Recovery reproduces the old binding fixture and runs the repaired test',
  async run(ctx) {
    const sandbox = mkdtempSync(join(tmpdir(), 'fu-main-8b6dd7af-old-'));
    try {
    const target = join(sandbox, directory);
    mkdirSync(target, { recursive: true });
    symlinkSync(join(repo, 'src/kit'), join(sandbox, 'src/kit'), 'dir');
    for (const suffix of ['.ts', '.test.ts']) {
      const file = `${directory}/${name}${suffix}`;
      const old = spawnSync('git', ['show', `${base}:${file}`], { cwd: repo, encoding: 'utf8' });
      if (old.error || old.status !== 0 || !old.stdout) return simWorldFailure(String(old.error ?? old.stderr), 'base fixture unreadable');
      writeFileSync(join(target, name + suffix), old.stdout);
    }
    const run = async (file: string) => {
      const child = Bun.spawn([process.execPath, 'test', file, '-t', testName], { cwd: repo, stdout: 'pipe', stderr: 'pipe' });
      const timer = setTimeout(() => child.kill(), 30000);
      try {
        const [status, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
        return { status, output: `${stdout}\n${stderr}` };
      } finally { clearTimeout(timer); }
    };
    const [oldRun, current] = await Promise.all([run(join(target, name + '.test.ts')), run(`${directory}/${name}.test.ts`)]);
    const oldOutput = oldRun.output;
    if (oldRun.status !== 1 || !oldOutput.includes('(fail) ' + testName) || !oldOutput.includes('assert.ok(alarm)') || !/\b0 pass\b/.test(oldOutput) || !/\b1 fail\b/.test(oldOutput)) {
      return simWorldFailure(oldOutput.slice(-4000), 'old fixture did not reproduce the named alarm assertion');
    }
    ctx.recorder.event('original-test-red', { commit: base, pass: 0, fail: 1 });
    const output = current.output;
    if (current.status !== 0 || !/\b1 pass\b/.test(output) || !/\b0 fail\b/.test(output)) {
      return simWorldFailure(output.slice(-4000), 'named repaired test did not pass');
    }
    ctx.recorder.event('named-test-green', { pass: 1, fail: 0 });
    return { ok: true };
    } finally { rmSync(sandbox, { recursive: true, force: true }); }
  },
}];
