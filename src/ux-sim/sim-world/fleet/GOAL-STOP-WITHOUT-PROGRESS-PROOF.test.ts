import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { redOf, SCENES } from './GOAL-STOP-WITHOUT-PROGRESS-PROOF.js';
for (const scene of SCENES) test(`stops only without progress: ${scene}`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'progress-'));
  try { expect(await redOf(scene, root)).toBeNull(); } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);
