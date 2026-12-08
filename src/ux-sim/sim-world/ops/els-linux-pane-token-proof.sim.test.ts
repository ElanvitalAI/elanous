import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exerciseLinuxPaneToken } from './els-linux-pane-token-proof.js';

test('a Linux pane token writes only for a proven live descendant', async () => {
  const root = mkdtempSync(join(tmpdir(), 'linux-pane-proof-'));
  try {
    expect(await exerciseLinuxPaneToken(root)).toEqual({
      descendant: 0,
      copiedToken: 1,
      reusedShellPid: 1,
      missingCredentials: 1,
      refusedByPaneProof: true,
      writes: ['ok'],
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
