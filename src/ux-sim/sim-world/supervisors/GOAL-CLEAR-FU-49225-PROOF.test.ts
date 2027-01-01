// The hand-cell test door runs the registered goal pack's real scenarios and expectations.
import { runSimKit } from '../../simkit/run.js';
import { readSimWorldExpectTable } from '../expect-load.js';
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { simWorldScenarios as clearFu } from './GOAL-CLEAR-FU-49225-PROOF.js';
import { simWorldScenarios as watch } from './WATCH-SURVIVES-A-CLOSED-INCIDENT.js';
import { simWorldScenarios as oneItem } from './ONE-ITEM-NEVER-ENDS-THE-TICK.js';

const root = join(import.meta.dir, '../../../..');
const expected = readSimWorldExpectTable(join(root, 'src/ux-sim/worlds/sim-world-expect.json'));
const pack = parse(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/GOAL-CLEAR-FU-49225-PROOF.yaml'), 'utf8'));

const scenes = [...clearFu, ...watch, ...oneItem];

test('the registered goal pack produces a green SimKit receipt', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'clear-fu-49225-simkit-'));
  try {
    const { graphStatus, receipt } = await runSimKit({
      ref: 'supervisors/GOAL-CLEAR-FU-49225-PROOF', seeds: [1], isolate: 'inline', parent,
      publish: () => null, sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect({ graphStatus, verdict: receipt.verdict }).toEqual({ graphStatus: 'done', verdict: 'green' });
    expect(receipt.scenes).toContain('GOAL-CLEAR-FU-49225-PROOF');
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 120_000);

for (const scene of scenes) {
  test(scene.id, async () => {
    expect(expected.entries[`supervisors/${scene.id}`].expect).toBe('green');
    expect(pack.scenarios.some((row: { id: string }) => row.id === scene.id)).toBe(true);
    for (const seed of [1, 2, 3, 4, 5]) {
      const universeRoot = mkdtempSync(join(tmpdir(), `clear-fu-49225-${seed}-`));
      try {
        const result = await scene.run({ universeRoot, seed, recorder: { event() {} } } as never);
        expect(result).toEqual({ ok: true });
      } finally {
        rmSync(universeRoot, { recursive: true, force: true });
      }
    }
  }, 120_000);
}

test('the goal test runs every scene of this goal', () => {
  expect(scenes.map(s => s.id).sort()).toEqual([
    'CLEAR-FU-49225-HARVEST-PR-OPEN',
    'CLEAR-FU-49225-PLACED-AGAIN',
    'GOAL-CLEAR-FU-49225-PROOF',
    'ONE-ITEM-NEVER-ENDS-THE-TICK',
    'ONE-ITEM-REPAIR-OFF',
    'ONE-ITEM-SYNTHETIC-LEDGER',
    'WATCH-SURVIVES-A-CLOSED-INCIDENT',
    'WATCH-SURVIVES-REPAIR-OFF',
    'WATCH-SURVIVES-SYNTHETIC-LEDGER',
  ]);
});
