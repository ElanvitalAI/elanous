import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-GUARDIAN-INFO-MAIL-REFUSED-PROOF.js';

test('info/coord reaches organ tick; refused request persists an owner commitment', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'guardian-mail-'));
  try { expect(await simWorldScenarios[0]!.run({ universeRoot } as SimWorldScenarioContext)).toEqual({ ok: true }); }
  finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
