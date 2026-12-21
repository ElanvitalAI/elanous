import { test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nexusMoneyScene } from './GOAL-MONEY-LEDGER-NEXUS-CRUD-PROOF.js';

test('Nexus CRUD changes running spot admission and refuses offline writes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ops-money-'));
  try { await nexusMoneyScene(root); }
  finally { rmSync(root, { recursive: true, force: true }); }
});
