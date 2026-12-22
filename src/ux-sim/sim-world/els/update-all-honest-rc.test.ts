import { test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { progressScene, targetScene } from './update-all-honest-rc.js';

for (const scene of [targetScene, (root: string) => progressScene(root, false), (root: string) => progressScene(root, true)]) {
  test(`ELS-UPDATE-ALL-HONEST-RC synthetic entry ${scene.name || 'progress'}`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'honest-rc-'));
    try { await scene(root); } finally { rmSync(root, { recursive: true, force: true }); }
  });
}
