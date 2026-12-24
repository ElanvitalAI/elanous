import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GREEN-IMMUNE-RECOVERY-TRIAGE-ROUTE-U1-HAND.js';
import type { SimWorldScenarioContext } from '../types.js';
test('U1-HAND recovery triage', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'green-immune-route-'));
  try { expect(await simWorldScenarios[0]!.run({ universeRoot, seed: 1 } as SimWorldScenarioContext)).toEqual({ ok: true }); }
  finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 30000);
