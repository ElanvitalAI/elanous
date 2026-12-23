import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-BATCH-MEMORY-AND-ROOM-PROOF.js';

for (const scene of simWorldScenarios) test(scene.title, async () => {
  const root = mkdtempSync(join(tmpdir(), 'batch-room-'));
  try { expect(await scene.run({ universeRoot: root, recorder: { event() {} } } as never)).toEqual({ ok: true }); }
  finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
