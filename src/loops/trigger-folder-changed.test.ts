import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { folderDispatches } from '../ux-sim/sim-world/ops/trigger-folder-changed.js';

test('folder-changed ignores dangling links, coalesces writes, and persists a held deletion through a scan failure', async () => {
  const root = mkdtempSync(join(tmpdir(), 'trigger-folder-changed-'));
  try {
    expect(await folderDispatches(root)).toEqual([0, 0, 1, 1, 1, 1, 2, 2]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
