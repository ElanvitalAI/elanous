import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { redOf, SCENES } from './GOAL-SPLIT-CARRIED-TO-HQ-PROOF.js';
for (const scene of SCENES) test(`split carried to HQ: ${scene}`, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'split-hq-'));
  try { expect(await redOf(scene, { universeRoot, random: () => 0.5 } as never)).toBeNull(); } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 150_000);
