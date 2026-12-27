import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseFleetFacts } from './fleet-triage.js';
import { simWorldScenarios as isolation } from '../../ux-sim/sim-world/supervisors/cell-landed-repository-isolation.js';
import { simWorldScenarios as landed } from '../../ux-sim/sim-world/supervisors/cell-landed-sorts-its-other-prs.js';
import type { SimWorldScenarioContext } from '../../ux-sim/sim-world/types.js';
import { runSimWorlds } from '../../ux-sim/sim-world/kernel.js';

test('combined remote fact guards reject invalid ids and contradictory flags', () => {
  const row = ['F', '7', 'a'.repeat(40), 'b'.repeat(40), '0', '-', '0', '1', '0'];
  expect(parseFleetFacts(row.join('\t')).get(7)?.inMain).toBe(true);
  for (const [index, value] of [[1, '0'], [1, '9007199254740992'], [4, 'unknown'], [5, 'bad'], [7, '2'], [8, '1']] as const) {
    const broken = [...row]; broken[index] = value;
    expect(parseFleetFacts(broken.join('\t')).size).toBe(0);
  }
});

test('repository isolation scene runs its real git and triage paths', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-scene-'));
  try {
    expect(isolation[0]?.id).toBe('CELL-LANDED-REPOSITORY-ISOLATION');
    expect(await isolation[0]!.run({ universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
    expect(landed[0]?.id).toBe('CELL-LANDED-SORTS-ITS-OTHER-PRS');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);

test('isolation scene is registered with a green expectation in both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-world-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: 'CELL-LANDED-REPOSITORY-ISOLATION', stateRoot: root, runId: 'repair', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict])).toEqual([['legacy', 'pass'], ['graph', 'pass']]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);
