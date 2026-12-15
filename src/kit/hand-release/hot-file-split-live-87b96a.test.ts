import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { observeHandReleaseSplit } from '../../ux-sim/sim-world/supervisors/hot-file-split-live-87b96a.js';

test('live release uses separate adapters and preserves eligible and ineligible release results', () => {
  const root = mkdtempSync(join(tmpdir(), 'hand-release-split-'));
  try {
    const { responsibilities, report, outside } = observeHandReleaseSplit(root);
    expect(report).toMatchObject({ status: 'done', worktrees: [], stopped: [], errors: [] });
    expect(outside).toMatchObject({ status: 'skipped', reason: 'SIM is not a shared pool hand', errors: [] });
    expect(responsibilities).toEqual(['./worktrees.js', './processes.js']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
