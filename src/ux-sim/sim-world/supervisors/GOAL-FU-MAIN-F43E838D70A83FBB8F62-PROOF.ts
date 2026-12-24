import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const file = 'src/ux-sim/sim-world/supervisors/judge-facts-local-batch.sim.test.ts';
const sourceFile = 'src/ux-sim/sim-world/supervisors/judge-facts-local-batch.ts';
const name = 'supervisors/JUDGE-FACTS-LOCAL-BATCH-PROOF';

function runTest(cwd: string) {
  const run = spawnSync(process.execPath, ['test', file], { cwd, encoding: 'utf8', timeout: 120_000, env: { ...process.env, FORCE_COLOR: '0' } });
  return { status: run.status, error: run.error?.message ?? null, signal: run.signal, output: `${run.stdout ?? ''}\n${run.stderr ?? ''}` };
}

// Copy only the two scene files. Other inputs stay linked to the actual checkout.
function mutant(root: string) {
  const levels = ['', 'src', 'src/ux-sim', 'src/ux-sim/sim-world', 'src/ux-sim/sim-world/supervisors'];
  for (let i = 0; i < levels.length; i++) {
    const dir = levels[i]!;
    mkdirSync(join(root, dir), { recursive: true });
    const omit = i + 1 < levels.length ? [levels[i + 1]!.split('/').at(-1)!] : ['judge-facts-local-batch.ts', 'judge-facts-local-batch.sim.test.ts'];
    for (const entry of readdirSync(join(repo, dir))) if (!omit.includes(entry)) symlinkSync(join(repo, dir, entry), join(root, dir, entry));
  }
  const source = readFileSync(join(repo, sourceFile), 'utf8');
  const start = source.indexOf('const cases: Record<number, readonly [string, string]> = {');
  const end = source.indexOf('\nconst row = ', start);
  const cell = 'contract: contract(pr), updatedAt:';
  if (start < 0 || end < 0 || source.split(cell).length !== 2) throw new Error('repair no longer has the expected shape');
  const old = `const contract: GoalContract = {
  contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
  core: [{ id: 'C1', claim: 'A merged PR without a ledger row is read from git and signed', security4: 'none', proof }],
  edges: [{ id: 'E1', case: 'Unconfirmed head', expect: 'pinned', proof }],
  universe: [{ id: 'U1', universe: 'test', event: 'merged PRs with no landed row', proof }],
};`;
  writeFileSync(join(root, sourceFile), (source.slice(0, start) + old + source.slice(end)).replace(cell, 'contract, updatedAt:'));
  writeFileSync(join(root, file), readFileSync(join(repo, file)));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-F43E838D70A83FBB8F62-PROOF',
  title: 'The original judge facts test passes and the removed repair fails',
  async run(ctx) {
    try {
      const fixed = runTest(repo);
      if (fixed.error || fixed.signal || fixed.status !== 0 || !fixed.output.includes(`(pass) ${name}`) || !/^\s*1 pass\s*$/m.test(fixed.output) || !/^\s*0 fail\s*$/m.test(fixed.output))
        return { ok: false, diff: `C1/U1: fixed test failed: ${JSON.stringify(fixed)}` };
      const dir = join(ctx.universeRoot, 'repair-removed');
      mutant(dir);
      const before = runTest(dir);
      if (before.error || before.signal || before.status !== 1 || !before.output.includes(`(fail) ${name}`) || !/^\s*0 pass\s*$/m.test(before.output) || !/^\s*1 fail\s*$/m.test(before.output) || !before.output.includes('second tick:'))
        return { ok: false, diff: `E1: removal did not reproduce the named failure: ${JSON.stringify(before)}` };
      ctx.recorder.event('fu-main-judge-facts', { fixed: '1 pass / 0 fail', removed: '0 pass / 1 fail', test: name });
      return { ok: true };
    } catch (error) { return { ok: false, diff: error instanceof Error ? error.stack ?? error.message : String(error) }; }
  },
}];
