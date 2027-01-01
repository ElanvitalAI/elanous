import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './APP-ENDED-NOTES.js';

for (const seed of [1, 2]) test(`APP-ENDED-NOTES: a sudden end leaves the last steps here, and nothing private (seed ${seed})`, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'ended-'));
  try {
    const outcome = await simWorldScenarios[0]!.run({ world: 'desktop', scenarioId: 'APP-ENDED-NOTES', engine: 'legacy', seed, universeRoot, random: () => seed / 3,
      device: () => { throw new Error('no device'); }, readProduct: () => { throw new Error('not read'); }, recorder: { event() {} } } as unknown as SimWorldScenarioContext);
    expect(outcome).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); }
}, 180_000);
