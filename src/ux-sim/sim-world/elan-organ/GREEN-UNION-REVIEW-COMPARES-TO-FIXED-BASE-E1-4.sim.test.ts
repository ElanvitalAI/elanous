import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GREEN-UNION-REVIEW-COMPARES-TO-FIXED-BASE-E1-4.js';
test('elan-organ/GREEN-UNION-REVIEW-COMPARES-TO-FIXED-BASE-E1-4', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'green-union-'));
  try { expect(await simWorldScenarios[0]!.run({ universeRoot } as SimWorldScenarioContext)).toEqual({ok:true}); }
  finally { rmSync(universeRoot, {recursive:true, force:true}); }
}, 120000);
