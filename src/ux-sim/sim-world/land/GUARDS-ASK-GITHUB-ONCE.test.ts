// 출처: 12-28 landing guards, 60 runs of direct-land: base-main, stale-base-revert and squash-message each 6 s for the same reading.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { guards } from './GUARDS-ASK-GITHUB-ONCE.js';
test('the guards of one landing ask GitHub once', async () => {
  const root = mkdtempSync(join(tmpdir(), 'guards-once-'));
  try { expect((await guards(root)).errors).toEqual([]); } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
