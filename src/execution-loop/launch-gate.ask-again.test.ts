import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openLaunchRequestDoor } from './launch-gate.js';

test('a spent request can be claimed after every fleet row failed before starting', () => {
  const root = mkdtempSync(join(tmpdir(), 'ask-again-'));
  try {
    const door = openLaunchRequestDoor({ root, admission: { holdFile: join(root, 'hold') },
      readFleetRows: () => [{ status: 'failed', started: false }] });
    const id = door.requestId('same goal');
    expect(door.consume(id).status).toBe('consumed');
    const claim = door.claim!(id);
    expect(claim.status).toBe('claimed');
    if (claim.status === 'claimed') claim.release();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
