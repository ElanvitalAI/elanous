import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { shapeScene } from './GOAL-FLEET-REPAIR-CAPSULE-SHAPE-B-PROOF.js';

for (const mutation of [false, true]) test('repair relaunch ' + (mutation ? 'without recovery and pin release is RED' : 'is green'), async () => {
  const root = mkdtempSync(join(tmpdir(), 'shape-b-'));
  try {
    expect(await shapeScene(root, mutation)).toEqual({ actualWorker: true, slotReleased: true, interrupted: true, missingScope: true, handed: !mutation, newest: !mutation, focused: true, bounded: true, waited: true, replaced: !mutation, delivered: !mutation });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
