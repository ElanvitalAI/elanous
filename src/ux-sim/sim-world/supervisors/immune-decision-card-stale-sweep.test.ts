import { test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cases, proveStaleSweep } from './immune-decision-card-stale-sweep.js';

for (const scene of cases) test(scene, async () => {
  const root = mkdtempSync(join(tmpdir(), 'decision-stale-sweep-'));
  try { await proveStaleSweep(root, scene); }
  finally { rmSync(root, { recursive: true, force: true }); }
});
