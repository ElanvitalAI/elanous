// 출처: TRAIN-PICKS-IN-SECONDS (12-28) — the scene's own two runs, for the desk
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { edges, speed, speedFromCheckout } from './TRAIN-PICKS-IN-SECONDS.js';
for (const [name, run] of Object.entries({ speed, speedFromCheckout, edges })) test(`train picks in seconds: ${name}`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-picks-'));
  try { expect((await run(root)).errors).toEqual([]); } finally { rmSync(root, { recursive: true, force: true }); }
}, 300_000);
