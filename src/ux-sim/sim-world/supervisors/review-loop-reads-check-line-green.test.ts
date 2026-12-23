import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exerciseCheckLineGreen } from './review-loop-reads-check-line-green.js';

const roots: string[] = [];
function root() { const path = mkdtempSync(join(tmpdir(), 'check-line-green-')); roots.push(path); return path; }
afterEach(() => { for (const path of roots.splice(0)) rmSync(path, { recursive: true, force: true }); });

test('current-head receipt is discovered and started, stale receipt is not', async () => {
  const actual = await exerciseCheckLineGreen(root());
  expect(actual).toEqual({ waits: [{ pr: 51721, head: 'a'.repeat(40) }], planned: 1, started: [{ pr: 51721, head: 'a'.repeat(40) }] });
});

test('only stale receipts produce no wait and start no review', async () => {
  const actual = await exerciseCheckLineGreen(root(), false);
  expect(actual).toEqual({ waits: [], planned: 0, started: [] });
});
