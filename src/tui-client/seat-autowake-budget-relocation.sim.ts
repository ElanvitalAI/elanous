import { expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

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
