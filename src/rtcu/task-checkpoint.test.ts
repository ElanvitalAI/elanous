import { test, expect } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openTaskCheckpoint } from './task-checkpoint.js';

test('checkpoint excludes typed values, rejects concurrent owners, corrupt state and missing identity', () => {
  const root = mkdtempSync(join(tmpdir(), 'rtcu-checkpoint-store-'));
  const identity = ['graph', 'run', 'node'];
  try {
    expect(() => openTaskCheckpoint(root, identity, true)).toThrow();
    const first = openTaskCheckpoint(root, identity, false);
    expect(() => openTaskCheckpoint(root, identity, true)).toThrow();
    first.begin();
    first.acknowledge('type private-value');
    first.close();
    const dir = join(root, 'computer-use', 'checkpoints');
    const file = join(dir, readdirSync(dir).find(f => f.endsWith('.json'))!);
    expect(readFileSync(file, 'utf8')).not.toContain('private-value');
    const resumed = openTaskCheckpoint(root, identity, true);
    expect(resumed.prefix).toEqual(['type [redacted]']);
    expect(resumed.matches(0, 'type [redacted]')).toBe(true);
    resumed.close();
    expect(() => openTaskCheckpoint(root, [...identity, 'changed'], true)).toThrow();
    writeFileSync(file, '{broken');
    expect(() => openTaskCheckpoint(root, identity, true)).toThrow();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// The public web build bundles this module, and the desktop app source is not published (0.4.24 rehearsal, 12-22).
test('nothing this module loads at run time lives in the unpublished desktop source', () => {
  const root = join(import.meta.dir, '../..');
  const seen = new Set<string>();
  const outside: string[] = [];
  const walk = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const { path } of new Bun.Transpiler({ loader: 'ts' }).scanImports(readFileSync(file, 'utf8'))) {
      if (!path.startsWith('.') || !path.endsWith('.js')) continue;
      const target = join(file, '..', path.replace(/\.js$/, '.ts'));
      if (target.startsWith(join(root, 'apps/desktop'))) outside.push(`${file} -> ${target}`);
      else if (existsSync(target)) walk(target);
    }
  };
  walk(join(import.meta.dir, 'task-checkpoint.ts'));
  expect(seen.size).toBeGreaterThan(2);
  expect(outside).toEqual([]);
});
