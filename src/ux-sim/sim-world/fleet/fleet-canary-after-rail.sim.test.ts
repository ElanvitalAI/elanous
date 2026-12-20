import { test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canaryScene } from './fleet-canary-after-rail.js';

for (const mode of ['open','fault','short','race','wrong','drift','retry'] as const) test('rail canary ' + mode, async () => {
  const root = mkdtempSync(join(tmpdir(),'canary-'));
  try { await canaryScene(root,mode); }
  finally { rmSync(root,{ recursive: true, force: true }); }
}, 90000);
