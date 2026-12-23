import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CASE_NAMES, redOf } from './host-memory-ledger-missions.js';

for (const name of CASE_NAMES) test(`host memory ledger missions${name}`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'mission-seat-'));
  try { expect(await redOf(name, root)).toBeNull(); } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
