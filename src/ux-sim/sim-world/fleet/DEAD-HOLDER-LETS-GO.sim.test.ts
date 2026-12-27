import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import { simWorldScenarios } from './DEAD-HOLDER-LETS-GO.js';
import type { SimWorldScenarioContext } from '../types.js';

test('fleet/DEAD-HOLDER-LETS-GO', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'dead-holder-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, recorder: { event() {}, step() {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
