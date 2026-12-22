import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('a timed-out shell call leaves no escapee', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'escapee-'));
  try {
    const result = await runSimWorlds({ worldId: 'worker', seed: 1, engine: 'both', only: 'SHELL-TIMEOUT-ESCAPEE', stateRoot, runId: 'escapee', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(s => s.verdict)).toEqual(['pass', 'pass']);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 120_000);
