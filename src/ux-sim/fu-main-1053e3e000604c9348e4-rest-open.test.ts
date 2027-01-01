import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

test('conditional audience scene runs through both supervisor engines', async () => {
  const table = JSON.parse(readFileSync('src/ux-sim/worlds/expect/supervisors/fu-main-1053e3e000604c9348e4-rest-open.json', 'utf8'));
  expect(table.entries['supervisors/FU-MAIN-1053E3E000604C9348E4-REST-OPEN'].expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'conditional-crowd-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: 'FU-MAIN-1053E3E000604C9348E4-REST-OPEN', stateRoot: root, runId: 'conditional-crowd', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason, row.diffFirstLine])).toEqual([['legacy', 'pass', null, null], ['graph', 'pass', null, null]]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
