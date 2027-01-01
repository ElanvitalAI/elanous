import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('nexus/APPS-PROTECT-BOTS on proof seeds', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'apps-protect-bots-'));
  try {
    const outcomes = [];
    for (const seed of [1, 2, 3]) {
      const summary = await runSimWorlds({ worldId: 'nexus', only: 'APPS-PROTECT-BOTS', stateRoot,
        runId: `apps-protect-bots-${seed}`, seed, engine: 'both', expectBaseFile: null, isolate: 'inline' });
      outcomes.push([seed, ...summary.scenarios.map(row => [row.verdict, row.diffFirstLine])]);
    }
    expect(outcomes).toEqual([[1, ['pass', null], ['pass', null]], [2, ['pass', null], ['pass', null]], [3, ['pass', null], ['pass', null]]]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 180_000);
