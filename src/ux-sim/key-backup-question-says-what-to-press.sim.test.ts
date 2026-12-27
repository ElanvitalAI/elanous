import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

for (const seed of [1, 2]) test(`backup owner question, seed ${seed}`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'backup-question-'));
  try {
    const result = await runSimWorlds({ worldId: 'desktop', seed, engine: 'legacy', only: 'KEY-BACKUP-QUESTION-SAYS-WHAT-TO-PRESS', stateRoot: root, runId: `backup-question-${seed}`, expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.verdict, row.observedReason])).toEqual([['pass', null]]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);
