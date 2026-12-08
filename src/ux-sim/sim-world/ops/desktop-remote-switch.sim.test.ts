import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exerciseDesktopReconnect } from './desktop-remote-switch.js';

test('concurrent desktop attaches share one PTY that survives all client disconnects', async () => {
  const root = await mkdtemp(join(tmpdir(), 'desktop-reconnect-'));
  try {
    expect(await exerciseDesktopReconnect(root, 'split-desktop-reconnect-test')).toEqual({
      statuses: ['attached', 'spawned'],
      restoredStatus: 'attached',
      snapshotLine: 'Output while disconnected',
      starts: 1,
      kills: 0,
      writes: [{ ptyId: 'fake-pty-1', data: 'echo resumed\r' }],
      delivered: true,
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
