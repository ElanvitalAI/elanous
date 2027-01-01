import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './six-ways-asked-why-people-leave.js';
import { createTestRecorder } from '../test-support.js';
for (const seed of [1, 2, 3]) test(`SIX-WAYS-ASKED-WHY-PEOPLE-LEAVE seed ${seed}`, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'departures-scene-'));
  try {
    const result = await simWorldScenarios[0]!.run({ world: 'fleet', scenarioId: 'SIX-WAYS-ASKED-WHY-PEOPLE-LEAVE', seed, engine: 'legacy', universeRoot, recorder: createTestRecorder(), readProduct: () => '', random: () => 0.5, device: <T>(id: string): T => { throw new Error(`unexpected device ${id}`); } });
    expect(result.ok).toBe(true);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
