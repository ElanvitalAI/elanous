import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

const id = 'GOAL-LAND-REPAIR-65710-PROOF';

test('PR #65710 repair proof runs the fleet scenario through both sim engines', async () => {
  const expectTable = JSON.parse(readFileSync('src/ux-sim/worlds/expect/supervisors/goal-land-repair-65710-proof.json', 'utf8')) as {
    entries: Record<string, { expect: string }>;
  };
  expect(expectTable.entries[`supervisors/${id}`]?.expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'land-repair-65710-proof-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors', seed: 1, engine: 'both', only: id,
      stateRoot: root, runId: 'land-repair-65710-proof', expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', null], ['graph', 'pass', null],
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);
