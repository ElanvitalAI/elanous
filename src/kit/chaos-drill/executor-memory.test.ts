import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { memoryFingerprint } from './executor.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

test('a same-size lesson rewrite changes the drill memory fingerprint', () => {
  const root = mkdtempSync(join(tmpdir(), 'chaos-memory-'));
  roots.push(root);
  const lesson = join(root, 'lessons.jsonl');
  writeFileSync(lesson, '{"grade":"auto"}\n');
  const before = memoryFingerprint([lesson]);
  writeFileSync(lesson, '{"grade":"held"}\n');
  expect(memoryFingerprint([lesson])).not.toBe(before);
});
