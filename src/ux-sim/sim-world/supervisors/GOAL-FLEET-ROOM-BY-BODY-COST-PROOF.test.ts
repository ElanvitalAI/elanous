import { test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bodyCostScene } from './GOAL-FLEET-ROOM-BY-BODY-COST-PROOF.js';
for (const edge of ['missions-running', 'just-placed', 'root-disk', 'root-disk-low', 'little-ram', 'msb1-17-46', 'closed-host', 'root-disk-unknown', 'read-once'] as const) test(`fleet room by body cost: ${edge}`, () => {
  const root = mkdtempSync(join(tmpdir(), 'body-cost-'));
  try { bodyCostScene(root, edge); } finally { rmSync(root, { recursive: true, force: true }); }
});
