import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './goal-land-repair-63337-proof.js';

test('live talk protects the keys page and keeps the names path', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'land-63337-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, seed: 1, recorder: { event() {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
