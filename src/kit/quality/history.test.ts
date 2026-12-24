import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const cli = join(import.meta.dir, 'history.ts');
function exec(cwd: string, command: string, args: string[]) {
  return spawnSync(command, args, { cwd, encoding: 'utf8', timeout: 15_000 }); // 출처: .rules/30-harness/testing-gates.md — 52-run test took 6.27s; allow extra time per subprocess under load.
}
function git(cwd: string, ...args: string[]) {
  const result = exec(cwd, 'git', args);
  if (result.status !== 0) throw new Error(result.stderr);
  return result.stdout.trim();
}
function fixture(cwd: string, a: boolean, b: boolean, c: boolean) {
  writeFileSync(join(cwd, 'sample.test.ts'), `import { test, expect } from 'bun:test';\ntest('a',()=>expect(${a}).toBe(true));\ntest('b',()=>expect(${b}).toBe(true));\ntest('c',()=>expect(${c}).toBe(true));\n`);
  git(cwd, 'add', 'sample.test.ts'); git(cwd, 'commit', '-qm', 'fixture');
  return git(cwd, 'rev-parse', 'HEAD');
}

test('real executions persist, cap history at 50, and retain the first observed failure beyond the cap', () => {
  const dir = mkdtempSync(join(tmpdir(), 'quality-history-'));
  try {
    git(dir, 'init', '-q'); git(dir, 'config', 'user.email', 'test@example.invalid'); git(dir, 'config', 'user.name', 'Test');
    const first = fixture(dir, false, true, true);
    expect(exec(dir, process.execPath, [cli, 'run', 'sample.test.ts']).status).toBe(1);
    const second = fixture(dir, true, false, true);
    expect(exec(dir, process.execPath, [cli, 'run', 'sample.test.ts']).status).toBe(1);
    const third = fixture(dir, true, true, false);
    expect(exec(dir, process.execPath, [cli, 'run', 'sample.test.ts']).status).toBe(1);
    for (const [name, commit] of [['a', first], ['b', second], ['c', third]]) {
      const show = exec(dir, process.execPath, [cli, 'show', 'sample.test.ts', name!]);
      expect(show.status).toBe(0);
      expect(show.stdout).toContain(`first failing commit: ${commit}`);
    }
    fixture(dir, true, true, true);
    for (let i = 0; i < 49; i++) expect(exec(dir, process.execPath, [cli, 'run', 'sample.test.ts']).status).toBe(0);
    const show = exec(dir, process.execPath, [cli, 'show', 'sample.test.ts', 'a']);
    const lines = show.stdout.trim().split('\n');
    expect(lines.length).toBe(52);
    expect(lines[1]).toBe(`first failing commit: ${first}`);
    expect(lines.slice(2).every(line => /\tpassed\t\d+(?:\.\d+)?s\t[0-9a-f]{40}$/.test(line))).toBe(true);
    writeFileSync(join(dir, 'sample.test.ts'), "import {test} from 'bun:test'; test('a',()=>{});\n");
    expect(exec(dir, process.execPath, [cli, 'run', 'sample.test.ts']).stderr).toContain('unknown commit');
    expect(exec(dir, process.execPath, [cli, 'show', 'sample.test.ts', 'a']).stdout).toContain('\tunknown\n');
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 90_000);

test('missing repository and missing test file fail instead of inventing history', () => {
  const dir = mkdtempSync(join(tmpdir(), 'quality-history-'));
  try {
    expect(exec(dir, process.execPath, [cli, 'show', 'absent.test.ts', 'x']).status).toBe(1);
    git(dir, 'init', '-q');
    expect(exec(dir, process.execPath, [cli, 'run', 'absent.test.ts']).status).toBe(1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
