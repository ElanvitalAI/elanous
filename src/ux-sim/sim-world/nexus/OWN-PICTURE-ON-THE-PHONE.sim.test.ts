import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './OWN-PICTURE-ON-THE-PHONE.js';
import type { SimWorldScenarioContext } from '../types.js';

test("a picture of the chat is seen on a phone too", async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'own-picture-scene-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, world: 'nexus', scenarioId: 'OWN-PICTURE-ON-THE-PHONE', engine: 'graph', seed: 1 } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
