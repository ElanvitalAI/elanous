import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './contract-queue-has-only-what-intake-takes.js';
import type { SimWorldScenarioContext } from '../types.js';

test('real conductor queue and intake agree across ticks', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'contract-queue-scene-'));
  try {
    const ctx = { universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
