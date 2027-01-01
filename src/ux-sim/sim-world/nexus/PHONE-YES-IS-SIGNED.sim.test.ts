import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './PHONE-YES-IS-SIGNED.js';
import type { SimWorldScenarioContext } from '../types.js';

test("a phone's yes to what cannot be undone counts with one signature for one question", async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'phone-yes-scene-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, world: 'nexus', scenarioId: 'PHONE-YES-IS-SIGNED', engine: 'graph', seed: 1 } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
