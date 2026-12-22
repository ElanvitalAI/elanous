import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './IMMUNE-FAIL-INTAKE-DEDUPE-SIGNATURE.js';

for (const seed of [1, 2]) test('supervisors/IMMUNE-FAIL-INTAKE-DEDUPE-SIGNATURE seed ' + seed, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'immune-inbox-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, seed } as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 30000);
