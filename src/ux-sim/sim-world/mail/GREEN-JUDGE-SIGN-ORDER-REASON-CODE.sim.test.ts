import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GREEN-JUDGE-SIGN-ORDER-REASON-CODE.js';

test('mail/GREEN-JUDGE-SIGN-ORDER-REASON-CODE', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'green-judge-sign-'));
  try { expect(await simWorldScenarios[0]!.run({ universeRoot } as SimWorldScenarioContext)).toEqual({ ok: true }); }
  finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60000);
