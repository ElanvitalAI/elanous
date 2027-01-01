import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './PHONE-CHAT-YES-IS-REFUSED-HERE.js';
import type { SimWorldScenarioContext } from '../types.js';

test("the computer refuses a phone's yes to a deletion in the chat; a no stays free", async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'phone-yes-scene-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, world: 'nexus', scenarioId: 'PHONE-CHAT-YES-IS-REFUSED-HERE', engine: 'graph', seed: 1 } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
