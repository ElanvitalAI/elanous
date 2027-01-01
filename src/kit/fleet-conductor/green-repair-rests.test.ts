import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { greenRepairRounds } from '../../ux-sim/sim-world/fleet/closed-cells-come-back.js';

test('a green test repair comes back only when its failure is reported again · an inbox that says nothing changes nothing', async () => {
  const root = mkdtempSync(join(tmpdir(), 'green-rests-'));
  try {
    expect(await greenRepairRounds(root)).toEqual({ read: 'done,routed,done,routed', unread: 'routed,routed,routed,routed' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
