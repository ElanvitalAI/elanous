import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './bot-memory-stays-with-its-bot.js';

for (const seed of [1, 2]) test(`bot memory scene seed ${seed}`, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'bot-memory-scene-'));
  try {
    const result = await simWorldScenarios[0]!.run({ seed, universeRoot, world: 'memory', scenarioId: 'BOT-MEMORY-STAYS-WITH-ITS-BOT', engine: 'legacy', recorder: { event() {} } } as unknown as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
