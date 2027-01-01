import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestRecorder } from '../test-support.js';
import { simWorldScenarios } from './a-moved-line-is-no-new-failure.js';

test('A-MOVED-LINE-IS-NO-NEW-FAILURE', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'moved-line-'));
  try {
    const result = await simWorldScenarios[0]!.run({ world: 'land', scenarioId: 'A-MOVED-LINE-IS-NO-NEW-FAILURE', seed: 1, engine: 'legacy', universeRoot, recorder: createTestRecorder(), readProduct: () => '', random: () => 0.5, device: <T>(id: string): T => { throw new Error(`unexpected device ${id}`); } });
    expect(result.ok).toBe(true);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
