// POST-LAND-CORE-59948: exercise the actual supervisors scenario-validation test with an isolated table.
// Existing independent GOAL proofs have explicit owners; unknown GOAL rows must not pass.
import { expect, test } from 'bun:test';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function runValidation(orphan: boolean): { exitCode: number; output: string } {
  const root = mkdtempSync(join(tmpdir(), 'scenario-orphan-'));
  try {
    const sourceWorld = join(import.meta.dir, '..');
    const world = join(root, 'sim-world');
    mkdirSync(world);
    for (const name of readdirSync(sourceWorld)) {
      if (name !== 'supervisors') symlinkSync(join(sourceWorld, name), join(world, name));
    }
    const supervisors = join(world, 'supervisors');
    mkdirSync(supervisors);
    for (const name of readdirSync(import.meta.dir)) {
      if (name !== 'expect.json' && name !== 'scenarios.test.ts') symlinkSync(join(import.meta.dir, name), join(supervisors, name));
    }
    cpSync(join(import.meta.dir, 'scenarios.test.ts'), join(supervisors, 'scenarios.test.ts'));
    const table = JSON.parse(readFileSync(join(import.meta.dir, 'expect.json'), 'utf8'));
    if (orphan) table.entries['supervisors/GOAL-SYNTHETIC-ORPHAN-59948'] = { expect: 'green', reason: 'Synthetic orphan' };
    writeFileSync(join(supervisors, 'expect.json'), JSON.stringify(table));
    const child = Bun.spawnSync([process.execPath, 'test', join(supervisors, 'scenarios.test.ts'), '-t', 'every scenario has exactly one expectation row'], { stdout: 'pipe', stderr: 'pipe' });
    return { exitCode: child.exitCode, output: new TextDecoder().decode(child.stdout) + new TextDecoder().decode(child.stderr) };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('the isolated scenario-validation entrance runs the existing valid table', () => {
  const result = runValidation(false);
  expect(result.exitCode).toBe(0);
  expect(result.output).toContain('1 pass');
  expect(result.output).toContain('0 fail');
}, 30_000);

test('an orphan GOAL expectation fails the real scenario-validation entrance', () => {
  const result = runValidation(true);
  expect(result.exitCode).not.toBe(0);
  expect(result.output).toContain('supervisors/GOAL-SYNTHETIC-ORPHAN-59948');
}, 30_000);
