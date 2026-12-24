import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const cli = join(import.meta.dir, 'history.ts');

test('a renamed file and test name retain earlier recorded results and first red', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'quality-history-rename-'));
  const call = (command: string, args: string[]) => spawnSync(command, args, { cwd, encoding: 'utf8', timeout: 15_000 }); // 출처: .rules/30-harness/testing-gates.md — the 52-run history test took 6.27s; allow one subprocess extra time under load.
  const git = (...args: string[]) => { const result = call('git', args); if (result.status !== 0) throw new Error(result.stderr); return result.stdout.trim(); };
  try {
    git('init', '-q'); git('config', 'user.email', 'test@example.invalid'); git('config', 'user.name', 'Test');
    const source = (name: string) => `import { test, expect } from 'bun:test';\n// Stable content lets Git identify this as a rename, even when the test title changes.\nconst value = false;\ntest('${name}', () => {\n  expect(value).toBe(true);\n});\n`;
    writeFileSync(join(cwd, 'old.test.ts'), source('old title'));
    git('add', 'old.test.ts'); git('commit', '-qm', 'original');
    const original = git('rev-parse', 'HEAD');
    expect(call(process.execPath, [cli, 'run', 'old.test.ts']).status).toBe(1);
    git('mv', 'old.test.ts', 'new.test.ts');
    writeFileSync(join(cwd, 'new.test.ts'), source('new title'));
    git('add', 'new.test.ts'); git('commit', '-qm', 'rename');
    const renamed = git('rev-parse', 'HEAD');
    expect(git('diff-tree', '-r', '-M', '--name-status', original, renamed)).toContain('old.test.ts\tnew.test.ts');
    expect(call(process.execPath, [cli, 'run', 'new.test.ts']).status).toBe(1);
    const show = call(process.execPath, [cli, 'show', 'new.test.ts', 'new title', '--formerly', 'old title']);
    const lines = show.stdout.trim().split('\n');
    expect(show.status).toBe(0);
    expect(lines[1]).toBe(`first failing commit: ${original}`);
    expect(lines.slice(2).map(line => line.split('\t')[3])).toEqual([renamed, original]);
    expect(lines.slice(2).every(line => /\tfailed\t\d+(?:\.\d+)?s\t[0-9a-f]{40}$/.test(line))).toBe(true);
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});
