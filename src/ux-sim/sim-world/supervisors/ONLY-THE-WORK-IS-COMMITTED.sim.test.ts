import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { workScene } from './ONLY-THE-WORK-IS-COMMITTED.js';

test('logs, ignored files and key files stay out of the commit, hold up no repair and do not land', async () => {
  const root = mkdtempSync(join(tmpdir(), 'only-work-'));
  try { expect(await workScene(root)).toEqual({ leftOut: 5, committed: 5, refused: 2, landed: 1 }); } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
