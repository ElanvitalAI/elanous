import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { driveHandTuiAfterEnospc, enospcScenePolicy } from './hand-tui-wedged-after-enospc.js';

test('the next queued input starts a turn after ENOSPC on the session-lock write', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hand-tui-enospc-'));
  try {
    const observed = await driveHandTuiAfterEnospc(root, true);
    expect(observed.queuedBeforeFault, observed.ptyError).toBe(true);
    expect(observed.childFault, observed.ptyError).toBe(true);
    expect(observed.parentFault, observed.ptyError).toBe(true);
    expect(observed.nextTurnStarted, observed.ptyError).toBe(true);
    expect(observed.ptyError).toBeUndefined();
    expect(observed.loggedEnospc).toBe(true);
    expect(observed.toolStatusUnavailable).toBe(false);
    expect(observed.paneTurn).toBe('idle');
    expect(observed.poolState).toBe('idle');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, enospcScenePolicy.testTimeoutMs);
