import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { shardCell } from './pack-dup-resolve.js';

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function writeExpect(entries: Record<string, { greenSince: string }>): string {
  const root = mkdtempSync(join(tmpdir(), 'sim-dup-resolve-'));
  roots.push(root);
  const expectDir = join(root, 'expect', 'desktop');
  mkdirSync(expectDir, { recursive: true });
  writeFileSync(join(expectDir, 'scene.json'), JSON.stringify({ schema: 1, entries }));
  return root;
}

test('reads a scene cell from matching engine-specific expect rows', () => {
  const root = writeExpect({
    'desktop/SCENE@legacy': { greenSince: '2026-12-20 CELL-COMMON' },
    'desktop/SCENE@graph': { greenSince: '2026-12-20 CELL-COMMON' },
  });

  expect(shardCell(root, 'desktop', 'SCENE')).toBe('CELL-COMMON');
});

test('does not invent one cell when engine-specific rows disagree', () => {
  const root = writeExpect({
    'desktop/SCENE@legacy': { greenSince: '2026-12-20 CELL-LEGACY' },
    'desktop/SCENE@graph': { greenSince: '2026-12-20 CELL-GRAPH' },
  });

  expect(shardCell(root, 'desktop', 'SCENE')).toBeNull();
});
