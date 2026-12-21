import { test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { moneyScene } from './GOAL-OPS-VALUES-MONEY-KEYS-PROOF.js';

test('ops-value CLI changes live spend guards and audits refused writers', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ops-money-'));
  try { await moneyScene(root); }
  finally { rmSync(root, { recursive: true, force: true }); }
});
