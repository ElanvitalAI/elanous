import { expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { buildPregateLightScript } from './live.js';

test('focused and changed-tsc measure the main-merged tree', () => {
  const repo = mkdtempSync(join(tmpdir(), 'pregate-focus-merge-'));
  try {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const put = (path: string, body: string) => { const file = join(repo, path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, body); };
    git('init', '-qb', 'main'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid');
    put('src/value.ts', 'export const value = 0;\n');
    put('src/value.test.ts', "import { test, expect } from 'bun:test'; import { value } from './value'; test('fixed on main', () => expect(value).toBe(1));\n");
    put('scripts/ci-typecheck-changed.ts', "import { value } from '../src/value'; if (value !== 1) process.exit(1);\n");
    git('add', '-A'); git('commit', '-qm', 'base'); git('checkout', '-qb', 'pr');
    put('src/change.ts', 'export const change = true;\n');
    put('src/change.test.ts', "import { expect, test } from 'bun:test'; import './value.test'; test('change', () => { expect(1).toBe(1); });\n");
    git('add', '-A'); git('commit', '-qm', 'pr'); const head = git('rev-parse', 'HEAD');
    git('checkout', '-q', 'main'); put('src/value.ts', 'export const value = 1;\n');
    git('add', '-A'); git('commit', '-qm', 'fix on main'); const main = git('rev-parse', 'HEAD');
    git('update-ref', 'refs/remotes/origin/main', main); git('checkout', '-q', '--detach', head);
    const result = spawnSync(process.execPath, ['-e', buildPregateLightScript(null)], { cwd: repo, encoding: 'utf8', env: { ...process.env, CLAUDECODE: undefined, AGENT: undefined, REPL_ID: undefined } });
    const match = /__GATE_DESK_PREGATE_BEGIN__\r?\n(.+)\r?\n__GATE_DESK_PREGATE_END__/u.exec(result.stdout);
    expect(match).not.toBeNull();
    const receipt = JSON.parse(match![1]!);
    expect(receipt.failure).toBeNull();
    expect(receipt.steps.find((s: { name: string }) => s.name === 'focused').exit).toBe(0);
    expect(receipt.steps.find((s: { name: string }) => s.name === 'changed-tsc').tree).toBe('main-merge');
    expect(receipt.measuredMain).toBe(main);
    expect(git('rev-parse', 'HEAD')).toBe(head);
  } finally { rmSync(repo, { recursive: true, force: true }); }
}, 60_000);
