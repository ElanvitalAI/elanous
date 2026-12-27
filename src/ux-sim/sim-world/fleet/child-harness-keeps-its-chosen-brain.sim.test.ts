import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('batch children keep the chosen relay, refuse unknown and record the default in both engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'chosen-brain-'));
  try {
    const result = await runSimWorlds({ worldId: 'fleet', seed: 1, engine: 'both', only: 'CHILD-HARNESS-KEEPS-ITS-CHOSEN-BRAIN', stateRoot, runId: 'chosen-brain', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(s => [s.engine, s.verdict, s.diffFirstLine])).toEqual([['legacy', 'pass', null], ['graph', 'pass', null]]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 60_000);
