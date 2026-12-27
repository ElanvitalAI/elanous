import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('two independent readings of a scene proof on main', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'reading-'));
  try {
    const result = await runSimWorlds({ worldId: 'judge', seed: 1, engine: 'both', only: 'READING-IN-PRODUCT', stateRoot, runId: 'reading', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(s => s.verdict)).toEqual(['pass', 'pass']);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 120_000); // not-policy: the two-engine scene timeout used by the sim harness
