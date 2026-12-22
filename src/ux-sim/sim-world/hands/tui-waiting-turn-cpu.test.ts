import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('a real TUI in a waiting turn stays under the CPU limit', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'tui-wait-'));
  try {
    const result = await runSimWorlds({ worldId: 'hands', seed: 1, engine: 'legacy', only: 'TUI-WAITING-TURN-CPU', stateRoot, runId: 'tui-wait', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(s => s.verdict)).toEqual(['pass']);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 120_000);
