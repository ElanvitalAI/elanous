import { test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestRecorder } from '../test-support.js';
import { simWorldScenarios } from './six-ways-asked-320-answers.js';
for (const seed of [1, 2, 3]) test(`SIX-WAYS-ASKED-320-ANSWERS seed ${seed}`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'asked-320-'));
  try { const result = await simWorldScenarios[0]!.run({ world: 'fleet', scenarioId: 'SIX-WAYS-ASKED-320-ANSWERS', seed, engine: 'legacy', universeRoot: root, recorder: createTestRecorder(), readProduct: () => '', random: () => 0.5, device: <T>(id: string): T => { throw new Error(`unexpected device ${id}`); } }); if (!result.ok) throw new Error(result.diff); } finally { rmSync(root, { recursive: true, force: true }); }
});
