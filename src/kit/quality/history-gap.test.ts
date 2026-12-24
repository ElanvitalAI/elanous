import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const cli = join(import.meta.dir, 'history.ts');
test('a gap cannot be mistaken for the first failure and out-of-order observations close it', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'quality-history-gap-'));
  const call = (command: string, args: string[]) => spawnSync(command, args, { cwd, encoding: 'utf8', timeout: 15_000 }); // 출처: .rules/30-harness/testing-gates.md — 52-run test took 6.27s; allow extra time per subprocess under load.
  const git = (...args: string[]) => { const p = call('git', args); if (p.status !== 0) throw new Error(p.stderr); return p.stdout.trim(); };
  try {
    git('init', '-q'); git('config', 'user.email', 'test@example.invalid'); git('config', 'user.name', 'Test');
    const file = join(cwd, 'a.test.ts');
    writeFileSync(file, "import {test,expect} from 'bun:test'; test('a',()=>expect(1).toBe(1));\n");
    git('add', 'a.test.ts'); git('commit', '-qm', 'green');
    const green = git('rev-parse', 'HEAD');
    writeFileSync(file, "import {test,expect} from 'bun:test'; test('a',()=>expect(1).toBe(2));\n");
    git('add', 'a.test.ts'); git('commit', '-qm', 'red');
    const red = git('rev-parse', 'HEAD');
    expect(call(process.execPath, [cli, 'run', 'a.test.ts']).status).toBe(1);
    expect(call(process.execPath, [cli, 'show', 'a.test.ts', 'a']).stdout).toContain(`unknown (missing or inconsistent result at ${green})`);
    git('checkout', '-q', green);
    expect(call(process.execPath, [cli, 'run', 'a.test.ts']).status).toBe(0);
    git('checkout', '-q', red);
    expect(call(process.execPath, [cli, 'show', 'a.test.ts', 'a']).stdout).toContain(`first failing commit: ${red}`);
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});
