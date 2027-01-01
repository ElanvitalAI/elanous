import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './HQ-LETS-A-DEVICE-IN.js';
import type { SimWorldScenarioContext } from '../types.js';

test('a new computer comes in by QR, number and finger once; nobody else does', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'hq-let-in-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, world: 'ops', scenarioId: 'HQ-LETS-A-DEVICE-IN', engine: 'graph', seed: 1, recorder: { event: () => {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
