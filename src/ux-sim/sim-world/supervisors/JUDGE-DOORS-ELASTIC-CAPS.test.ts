import { test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { proveElasticCaps } from './JUDGE-DOORS-ELASTIC-CAPS.js';

test('real judge and self-breach ticks size doors from synthetic demand and room', async () => {
  const root = mkdtempSync(join(tmpdir(), 'judge-elastic-caps-'));
  try { await proveElasticCaps(root); } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);
