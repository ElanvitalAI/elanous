import { expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';

function budgetImportTarget(caller: string, source: string): string {
  const match = source.match(/import\s*\{[^}]*\breadSeatBudgetUsage\b[^}]*\}\s*from\s*['"]([^'"]+)['"]/s);
  if (!match) throw new Error(`Missing readSeatBudgetUsage import in ${caller}`);
  return resolve(dirname(caller), match[1].replace(/\.js$/, '.ts'));
}

export function run(): void {
  const oldPath = 'src/dashboard/input/seat-autowake-budget.ts';
  const newPath = 'src/tui-client/seat-autowake-budget.ts';
  expect(existsSync(oldPath)).toBe(false);
  expect(existsSync(newPath)).toBe(true);
  const baseline = 'ba1a9902495bbf8e7c5ccf1a17d3b5136f8fbf86';
  const original = execFileSync('git', ['show', `${baseline}:${oldPath}`]);
  expect(readFileSync(newPath).equals(original)).toBe(true);
  const summary = execFileSync('git', ['diff', '--find-renames=100%', '--summary', baseline, '--', oldPath, newPath], { encoding: 'utf8' });
  expect(summary).toContain('rename src/{dashboard/input => tui-client}/seat-autowake-budget.ts (100%)');
}

test('seat-autowake-budget moves to tui-client with identical bytes and 100% rename similarity', run);

test('live classic and next wake callers import the relocated helper, not the obsolete path', () => {
  const relocated = resolve('src/tui-client/seat-autowake-budget.ts');
  for (const caller of ['src/dashboard/input/seat-autowake.ts', 'src/tui-client/next-mail-wake.ts']) {
    expect(budgetImportTarget(caller, readFileSync(caller, 'utf8'))).toBe(relocated);
  }
});

test('caller check distinguishes an obsolete helper import', () => {
  const caller = 'src/dashboard/input/seat-autowake.ts';
  const obsolete = "import { readSeatBudgetUsage } from './seat-autowake-budget.js';";
  expect(budgetImportTarget(caller, obsolete)).not.toBe(resolve('src/tui-client/seat-autowake-budget.ts'));
});
