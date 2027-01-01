import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './PHONE-PAGES-ASK-THE-FINGER.js';
import type { SimWorldScenarioContext } from '../types.js';

test("the pages of the phone app ask for the finger where the computer wants it", async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'phone-yes-scene-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, world: 'nexus', scenarioId: 'PHONE-PAGES-ASK-THE-FINGER', engine: 'graph', seed: 1 } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
