import { test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fiftyDue, ninetyDue, oneLetter } from './EVERY-DUE-LOOP-GETS-A-TURN.js';

for (const run of [fiftyDue, ninetyDue, oneLetter]) test(run.name, async () => {
  const root = mkdtempSync(join(tmpdir(), 'every-due-'));
  try { await run(root); } finally { rmSync(root, { recursive: true, force: true }); }
});
