import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { measure } from './measure.js';

const GREEN = { code: 0, out: ' 1 pass\n' }, RED = { code: 1, out: '(fail) value\n' }, KILLED = { code: 137, out: 'Killed' }; // not-policy: what bun and the kernel answer
/** A new test and the product line it needs; the first run is on the work, the second without the product's change. */
async function state(...runs: Array<typeof GREEN>): Promise<{ state: string; by: string }> {
  const root = mkdtempSync(join(tmpdir(), 'measure-killed-')), repo = join(root, 'repo');
  try {
    mkdirSync(join(repo, 'src'), { recursive: true });
    const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    git('init', '-q'); writeFileSync(join(repo, 'src/rule.ts'), 'export const value = 1;\n'); git('add', '.'); git('commit', '-qm', 'base'); const base = git('rev-parse', 'HEAD');
    writeFileSync(join(repo, 'src/rule.ts'), 'export const value = 2;\n'); writeFileSync(join(repo, 'src/a.test.ts'), 'test\n'); git('add', '.'); git('commit', '-qm', 'work');
    const got = await measure({ repo, folder: join(root, 'parts'), refs: [base], head: git('rev-parse', 'HEAD'), runMs: 1000, lines: [{ id: 'C1', show: ['src/a.test.ts'] }], run: async () => runs.shift()! }); // not-policy: the fake run ends at once
    return got.get('C1')!;
  } finally { rmSync(root, { recursive: true, force: true }); }
}
test('a run ended for its memory proves nothing, on the work or without it', async () => {
  expect((await state(GREEN, RED)).state).toBe('green');
  expect(await state(GREEN, KILLED)).toMatchObject({ state: 'said', by: expect.stringContaining('not measured') });
  expect((await state(KILLED)).state).toBe('said');
  expect((await state(RED)).state).toBe('red');
});
