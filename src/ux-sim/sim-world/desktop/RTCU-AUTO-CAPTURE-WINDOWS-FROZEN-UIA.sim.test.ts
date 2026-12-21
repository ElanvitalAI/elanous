import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('desktop pack replays the frozen UIA receipt on both engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'desktop-freeze-'));
  try {
    const summary = await runSimWorlds({ worldId: 'desktop', only: 'RTCU-AUTO-CAPTURE-WINDOWS-FROZEN-UIA',
      engine: 'both', seed: 1, stateRoot, runId: 'freeze', expectBaseFile: null });
    expect(summary.scenarios.map(s => [s.engine, s.verdict, s.diffFirstLine]).sort()).toEqual([
      ['graph', 'pass', null], ['legacy', 'pass', null],
    ]);
    expect(summary.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 60000);
