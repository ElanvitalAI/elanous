import { expect, test } from 'bun:test';
import { simCli } from '../../ux-sim/in-process-cli.js';
import { lstatSync, mkdtempSync, mkdirSync, readFileSync, symlinkSync, watch, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkoutSourceAtRoot } from './sim-evidence.js';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const tracked = join(root, 'src/ux-sim/sim-world/supervisors/goal-one-48613-link.ts');

test('sim world proof runs in parallel without touching the tracked scene source', async () => {
  const before = lstatSync(tracked);
  const content = readFileSync(tracked, 'utf8');
  expect(before.isFile()).toBe(true);
  expect(before.isSymbolicLink()).toBe(false);
  const changes: string[] = [];
  const watcher = watch(dirname(tracked), (_event, name) => {
    if (name?.toString() === 'goal-one-48613-link.ts') changes.push(name.toString());
  });
  try {
    const runs = [1, 2, 3].map(seed => simCli(['sim', 'world', 'run', 'supervisors', '--only', 'GOAL-ONE-48613-PROOF', '--seed', String(seed), '--engine', 'both'], {
      mode: 'spawn', allowPaths: [['sim', 'world', 'run']], cwd: root, timeoutMs: 90_000,
    }));
    const results = await Promise.all(runs);
    for (const result of results) {
      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.stdout).toContain('"pass":2');
    }
    expect(changes).toEqual([]);
    const after = lstatSync(tracked);
    expect(after.isFile()).toBe(true);
    expect(after.isSymbolicLink()).toBe(false);
    expect(after.ino).toBe(before.ino);
    expect(readFileSync(tracked, 'utf8')).toBe(content);
  } finally { watcher.close(); }
}, 120_000);

test('checkout fixture rejects external and missing scene sources', () => {
  const base = mkdtempSync(join(tmpdir(), 'checkout-root-'));
  const repo = join(base, 'repo');
  const outside = join(base, 'outside.ts');
  mkdirSync(join(repo, 'src'), { recursive: true });
  writeFileSync(outside, 'export const outside = true;\n');
  writeFileSync(join(repo, 'src/inside.ts'), 'export const inside = true;\n');
  symlinkSync(outside, join(repo, 'src/escape.ts'));
  const read = checkoutSourceAtRoot(repo);
  expect(read('ab'.repeat(20), 'src/inside.ts', 1)).toBe('export const inside = true;\n');
  expect(read('ab'.repeat(20), 'src/escape.ts', 1)).toBeNull();
  expect(read('ab'.repeat(20), '../outside.ts', 1)).toBeNull();
  expect(read('ab'.repeat(20), 'src/missing.ts', 1)).toBeNull();
});
