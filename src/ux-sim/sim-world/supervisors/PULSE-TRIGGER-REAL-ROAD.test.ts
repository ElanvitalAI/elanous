import { test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { triggerCut } from './pulse-cut-by-trigger-says-step-rest-c1.js';

test('trigger executor timeout records and reports the running guardian step once', async () => {
  const root = mkdtempSync(join(tmpdir(), 'guardian-trigger-road-'));
  try { await triggerCut(root); } finally { rmSync(root, { recursive: true, force: true }); }
}, 300000);
