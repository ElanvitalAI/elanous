import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { redOf, SCENES } from './GOAL-BODY-DOES-ONE-PIECE-PROOF.js';
for (const scene of SCENES) test(`a body does one piece: ${scene}`, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'one-piece-'));
  try { expect(await redOf(scene, { universeRoot, random: () => 0.5 } as never)).toBeNull(); } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
