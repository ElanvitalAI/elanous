// Reproduce #59948 through the real supervisors scenario-validation test, in an isolated universe.
import { cpSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const orphan = 'supervisors/GOAL-SYNTHETIC-ORPHAN-59948';

function validate(root: string, injected: boolean): { exit: number; output: string } {
  const sourceWorld = join(import.meta.dir, '..');
  const source = join(sourceWorld, 'supervisors');
  const world = join(root, 'sim-world');
  mkdirSync(world, { recursive: true });
  for (const name of readdirSync(sourceWorld)) {
    if (name !== 'supervisors') symlinkSync(join(sourceWorld, name), join(world, name));
  }
  const target = join(world, 'supervisors');
  mkdirSync(target);
  for (const name of readdirSync(source)) {
    if (name !== 'expect.json' && name !== 'scenarios.test.ts') symlinkSync(join(source, name), join(target, name));
  }
  cpSync(join(source, 'scenarios.test.ts'), join(target, 'scenarios.test.ts'));
  const table = JSON.parse(readFileSync(join(source, 'expect.json'), 'utf8'));
  if (injected) table.entries[orphan] = { expect: 'green', reason: 'Synthetic orphan' };
  writeFileSync(join(target, 'expect.json'), JSON.stringify(table));
  const run = Bun.spawnSync([process.execPath, 'test', join(target, 'scenarios.test.ts'), '-t', 'every scenario has exactly one expectation row'], { stdout: 'pipe', stderr: 'pipe' });
  return { exit: run.exitCode, output: run.stdout.toString() + run.stderr.toString() };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-59948-PROOF',
  title: 'Reject orphan supervisor expectation rows',
  async run(ctx) {
    const valid = validate(join(ctx.universeRoot, 'valid'), false);
    const invalid = validate(join(ctx.universeRoot, 'orphan'), true);
    const checks = {
      validPasses: valid.exit === 0 && valid.output.includes('1 pass') && valid.output.includes('0 fail'),
      orphanRejected: invalid.exit !== 0 && invalid.output.includes('every scenario has exactly one expectation row') && invalid.output.includes(orphan),
    };
    ctx.recorder.event('supervisor-expectation-validation', { validExit: valid.exit, orphanExit: invalid.exit, ...checks });
    if (!checks.validPasses) return simWorldFailure(`valid table unexpectedly failed: ${valid.output}`, 'valid scenario control failed');
    if (!checks.orphanRejected) return simWorldFailure(`synthetic orphan was not rejected: exit ${invalid.exit}; ${invalid.output}`, 'orphan expectation bypassed validation');
    return { ok: true };
  },
}];
