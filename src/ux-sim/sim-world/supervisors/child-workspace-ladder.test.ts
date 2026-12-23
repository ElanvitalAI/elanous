import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exerciseWorkspace } from './child-workspace-ladder.js';
for (const edge of ['shared', 'unsupported', 'partial'] as const) {
  test(`child workspace ${edge}: real driver, private writes and common cleanup`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'child-workspace-'));
    try { expect(await exerciseWorkspace(root, edge)).toMatchObject({ ok: true }); }
    finally { rmSync(root, { recursive: true, force: true }); }
  });
}
