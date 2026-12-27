import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const file = 'src/ux-sim/sim-world/fleet/subagent-code-member.test.ts';
const sourceFile = 'src/ux-sim/sim-world/fleet/subagent-code-member.ts';
const filter = 'push-wrap-(undo|mixed)';
const failingName = 'subagent CODE member push-wrap-mixed';

function runTest(cwd: string) {
  const run = spawnSync(process.execPath, ['test', file, '-t', filter], {
    cwd,
    encoding: 'utf8',
    timeout: 120_000,
    env: { ...process.env, FORCE_COLOR: '0' },
  });
  return { status: run.status, error: run.error?.message ?? null, signal: run.signal, output: `${run.stdout ?? ''}\n${run.stderr ?? ''}` };
}

function mutant(root: string) {
  const levels = ['', 'src', 'src/ux-sim', 'src/ux-sim/sim-world', 'src/ux-sim/sim-world/fleet'];
  for (let i = 0; i < levels.length; i++) {
    const dir = levels[i]!;
    mkdirSync(join(root, dir), { recursive: true });
    const omit = i + 1 < levels.length ? [levels[i + 1]!.split('/').at(-1)!] : ['subagent-code-member.ts', 'subagent-code-member.test.ts'];
    for (const entry of readdirSync(join(repo, dir))) if (!omit.includes(entry)) symlinkSync(join(repo, dir, entry), join(root, dir, entry));
  }
  const source = readFileSync(join(repo, sourceFile), 'utf8');
  const repairLine = "    cellBodies: () => new Map(ids.map(id => [id, `Make docs/${id}.md.`])),\n";
  if (source.split(repairLine).length !== 2) throw new Error('repair no longer has the expected shape');
  writeFileSync(join(root, sourceFile), source.replace(repairLine, ''));
  writeFileSync(join(root, file), readFileSync(join(repo, file)));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-F4FEABC3AA774F0EC3E0-PROOF',
  title: 'The subagent-code-member push-wrap-undo and push-wrap-mixed tests pass after repair and push-wrap-mixed fails when the repair is removed',
  async run(ctx) {
    try {
      const fixed = runTest(repo);
      if (fixed.error || fixed.signal || fixed.status !== 0 || !/^\s*2 pass\s*$/m.test(fixed.output) || !/^\s*0 fail\s*$/m.test(fixed.output))
        return { ok: false, diff: `C1/U1: fixed test failed: ${JSON.stringify(fixed)}` };
      const dir = join(ctx.universeRoot, 'repair-removed');
      mutant(dir);
      const before = runTest(dir);
      if (before.error || before.signal || before.status !== 1 || !before.output.includes(`(fail) ${failingName}`) || !/^\s*1 pass\s*$/m.test(before.output) || !/^\s*1 fail\s*$/m.test(before.output))
        return { ok: false, diff: `E1: removal did not reproduce the named failure: ${JSON.stringify(before)}` };
      ctx.recorder.event('fu-main-subagent-code-member', { fixed: '2 pass / 0 fail', removed: '1 pass / 1 fail', failingName });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: error instanceof Error ? error.stack ?? error.message : String(error) };
    }
  },
}];
