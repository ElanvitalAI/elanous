import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-FAIL-STRUCT-ED73E9CB7F4D3799AC1C-14-PROOF.js';

test('OP CEO tick registry accepts the real graph and rejects the old root', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'op-ceo-registry-'));
  try { expect(await simWorldScenarios[0]!.run({ universeRoot } as SimWorldScenarioContext)).toEqual({ ok: true }); }
  finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
