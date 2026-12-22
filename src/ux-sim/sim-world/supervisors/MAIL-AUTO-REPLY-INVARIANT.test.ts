import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runSimWorlds } from '../kernel.js';

test('MAIL-AUTO-REPLY-INVARIANT: 24h replay — ping-pong 0 · self loops 0 · KPIs equal the plan (3 seeds)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'auto-reply-scene-'));
  try {
    for (const seed of [1, 2, 3]) {
      const result = await runSimWorlds({ worldId: 'supervisors', seed, engine: 'legacy', only: 'MAIL-AUTO-REPLY-INVARIANT', stateRoot: root, runId: `auto-reply-${seed}`, expectBaseFile: null, isolate: 'inline' });
      if (!result.ok) throw new Error(JSON.stringify(result.scenarios));
      expect(result.scenarios.map(row => row.verdict)).toEqual(['pass']);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 300000);
