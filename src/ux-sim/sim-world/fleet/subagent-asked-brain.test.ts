import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const only of ['SUBAGENT-ASKED-BRAIN-L0', 'SUBAGENT-ASKED-BRAIN-L2B']) test(`${only} passes in both SimKit engines`, async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'asked-brain-'));
  try {
    const result = await runSimWorlds({ worldId: 'fleet', seed: 1, engine: 'both', only, stateRoot, runId: 'asked-brain', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(s => s.verdict)).toEqual(['pass', 'pass']);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 60_000);
