import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './IMMUNE-RECOVERY-TRIAGE-ROUTE-V2.js';
import type { SimWorldScenarioContext } from '../types.js';

for (const seed of [1, 2]) test(`HEAL handoff routes and lifecycle, seed ${seed}`, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'immune-routing-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, seed } as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 30000);
