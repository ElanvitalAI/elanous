// SIM-WORLD guardian test for GRD-FUEL-KEYS-R3-EDGES (seeds 1..5 · both engines legacy + graph).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { fuelKeysR3EdgesScenarios } from './fuel-keys-r3-edges.js';

const EXPECT_PATH = join(import.meta.dir, '../../worlds/sim-world-expect.json');

describe('Terra r3 edges · GRD-FUEL-KEYS-R3-EDGES sim-world', () => {
  test('scene is registered in guardian pack and expect table', () => {
    expect(fuelKeysR3EdgesScenarios.map(s => s.id)).toEqual(['GRD-FUEL-KEYS-R3-EDGES']);
    const pack = loadSimWorldPack('guardian', SIM_WORLD_PACK_ROOT);
    expect(pack.scenarios.some(s => s.id === 'GRD-FUEL-KEYS-R3-EDGES')).toBe(true);
    const table = readSimWorldExpectTable(EXPECT_PATH);
    expect(table.entries['guardian/GRD-FUEL-KEYS-R3-EDGES']?.expect).toBe('green');
  });

  for (const seed of [1, 2, 3, 4, 5]) {
    test(`seed ${seed} · both engines persist the done-when observations`, async () => {
      const root = mkdtempSync(join(tmpdir(), `sim-fkr3-s${seed}-`));
      const runId = `sim-fkr3-s${seed}`;
      try {
        const result = await runSimWorlds({
          worldId: 'guardian',
          only: 'GRD-FUEL-KEYS-R3-EDGES',
          engine: 'both',
          seed,
          stateRoot: root,
          runId,
          expectBaseFile: null,
          isolate: 'inline',
        });
        expect(result.ok).toBe(true);
        expect(result.scenarios).toHaveLength(2);
        for (const row of result.scenarios) {
          expect(row).toMatchObject({ scenario: 'GRD-FUEL-KEYS-R3-EDGES', actual: 'pass', verdict: 'pass' });
          const eventsPath = join(root, 'sim-world', runId, `${row.scenario}@${row.engine}`, 'events.jsonl');
          const observations = readFileSync(eventsPath, 'utf8').trim().split('\n')
            .map(line => JSON.parse(line))
            .filter(event => event.kind === 'guardian:fuel-keys-r3-edges');
          expect(observations).toHaveLength(1);
          expect(observations[0].data).toMatchObject({
            seed,
            engine: row.engine,
            unknownCreds: ['unknown', 'unknown'],
            unrefreshedSoon: [expect.stringMatching(/^codex-home:/)],
            removeFailureRecorded: true,
            removeError: expect.stringContaining('EACCES'),
            firstNullNote: expect.stringContaining('usage unknown'),
            noneClaimLine: expect.stringContaining('no acceptable model under the budget'),
            policyTiers: { tierHard: 'hard', tierMedium: 'medium', tierEasy: 'easy' },
            llmAccountsNoneComment: expect.stringContaining('`none`'),
          });
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }, 30_000); // 출처: 내부 문서 `CONDUCTOR` — 5-seed both-engine guardian sim run on loaded build host
  }
});
