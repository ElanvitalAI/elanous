import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './stop-door-cross-process.js';
import type { SimWorldScenarioContext } from '../types.js';

test('STALL-DOOR-CROSS-PROCESS-4: scene driver checks pending and acknowledgement across processes', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'stall-door-scene-'));
  try {
    const ctx = { universeRoot, seed: 1, engine: 'test', recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 20_000);
