import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('supervisors/LOOP-PRELAUNCH-GATE-MEMO passes on both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-trigger-memo-'));
  try {
    const res = await runSimWorlds({
      worldId: 'supervisors', only: 'LOOP-PRELAUNCH-GATE-MEMO', engine: 'both', seed: 1,
      stateRoot: root, runId: 'memo-s1', expectBaseFile: null, isolate: 'inline',
    });
    expect(res.scenarios.map(row => row.diffFirstLine ?? row.verdict)).toEqual(['pass', 'pass']);
    expect(res.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);
