import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

// Selected by graphs/policies/path-required-scenes.yaml: the scene starts the CLI as a child, so no import leads to it.
test('DOCTOR-LIGHT-ENTRY: doctor help, version and remedy load no diagnostic parts', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'doctor-light-entry-'));
  try {
    const { scenarios } = await runSimWorlds({ worldId: 'ops', only: 'DOCTOR-LIGHT-ENTRY', stateRoot, runId: 'doctor-light-entry',
      engine: 'both', seed: 1, expectBaseFile: null, isolate: 'inline' });
    // Repair TS2339 from 019a141afc80 (#51879): SimWorldVerdictRecord exposes diffFirstLine, not diff.
    expect(scenarios.map(row => [row.engine, row.verdict, row.diffFirstLine ?? ''])).toEqual([['legacy', 'pass', ''], ['graph', 'pass', '']]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 120_000);
