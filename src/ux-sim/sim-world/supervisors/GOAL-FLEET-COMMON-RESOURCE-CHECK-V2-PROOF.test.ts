import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { missionResourceScene } from './GOAL-FLEET-COMMON-RESOURCE-CHECK-V2-PROOF.js';
for (const edge of ['ready', 'withdraw', 'stale'] as const) test(`mission common room: ${edge}`, () => {
  const root = mkdtempSync(join(tmpdir(), 'mission-room-'));
  try {
    missionResourceScene(root, edge);
    if (edge !== 'ready') expect(() => missionResourceScene(root, edge, false)).toThrow('new work must stop');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
