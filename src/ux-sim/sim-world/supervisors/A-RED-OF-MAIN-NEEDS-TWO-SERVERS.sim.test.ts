import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { redScene } from './A-RED-OF-MAIN-NEEDS-TWO-SERVERS.js';

test('main is called broken only when two servers say the same of the same commit', async () => {
  const root = mkdtempSync(join(tmpdir(), 'red-two-'));
  try { expect((await redScene(root)).web.ok).toBe(true); } finally { rmSync(root, { recursive: true, force: true }); }
});
