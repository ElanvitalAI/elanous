import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './bot-memory-stays-with-its-bot-rest-u1.js';

for (const seed of [1, 2]) test(`bot memory U1 scene seed ${seed}`, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'bot-memory-u1-scene-'));
  try {
    const ctx = { seed, universeRoot, world: 'memory', scenarioId: 'BOT-MEMORY-STAYS-WITH-ITS-BOT-REST-U1', engine: 'legacy', recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
