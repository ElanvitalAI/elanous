import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bodyRoomScene } from './GOAL-GUARDIAN-BODY-ROOM-TABLE-PROOF.js';
for (const edge of ['shut', 'open', 'old', 'unmeasured'] as const) test(`room by body: ${edge}`, () => {
  const root = mkdtempSync(join(tmpdir(), 'body-room-'));
  try {
    bodyRoomScene(root, edge);
    if (edge === 'shut') expect(() => bodyRoomScene(join(root, 'before'), edge, false)).toThrow('must be a known fact');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
