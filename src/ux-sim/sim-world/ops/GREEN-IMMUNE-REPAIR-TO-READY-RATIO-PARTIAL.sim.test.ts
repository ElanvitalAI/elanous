import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GREEN-IMMUNE-REPAIR-TO-READY-RATIO-PARTIAL.js';

test('ops/GREEN-IMMUNE-REPAIR-TO-READY-RATIO-PARTIAL', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'green-repair-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot } as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120000);
