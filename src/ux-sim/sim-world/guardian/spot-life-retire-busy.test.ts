// SIM-WORLD guardian test for SPOT-LIFE-RETIRE-BUSY (seeds 1..3 · both engines) ⊕ the observation itself.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { observeSpotLifeRetire, simWorldScenarios } from './spot-life-retire-busy.js';

const EXPECT_PATH = join(import.meta.dir, '../../worlds/sim-world-expect.json');
const NOW = new Date('2026-12-11T03:00:00Z');

describe('SPOT-LIFE-RETIRE-BUSY · max_life_h at lease end ⊕ zombie spots', () => {
  test('scene is registered in the guardian pack and expect shards', () => {
    expect(simWorldScenarios.map(s => s.id)).toEqual(['SPOT-LIFE-RETIRE-BUSY']);
    expect(loadSimWorldPack('guardian', SIM_WORLD_PACK_ROOT).scenarios.some(s => s.id === 'SPOT-LIFE-RETIRE-BUSY')).toBe(true);
    expect(readSimWorldExpectTable(EXPECT_PATH).entries['guardian/SPOT-LIFE-RETIRE-BUSY']?.expect).toBe('green');
  });

  test('max_life 넘은 바쁜 스팟 리스 끝에 퇴역 · 원장 밖 스팟 0 · edges unchanged', async () => {
    const root = mkdtempSync(join(tmpdir(), 'spot-life-'));
    try {
      const o = await observeSpotLifeRetire(root, NOW);
      expect(o.leaseHeld).toEqual({ retire: [], why: {} });
      expect(o.leaseEnded).toEqual({ retire: ['spot-old-busy', 'spot-zombie'], why: { 'spot-old-busy': 'life', 'spot-zombie': 'zombie' } });
      expect(o.worldUnread).toEqual({ retire: ['spot-old-busy'], why: { 'spot-old-busy': 'life' } });
      // SPOT-ZOMBIE-BUSY: placed batch · unreadable conductor ledger · ssh signal failure (each at its nodeFacts boundary) → zombie kept
      for (const t of [o.zombieBusy, o.ledgerUnread, o.loadUnread]) expect(t).toEqual({ retire: ['spot-old-busy'], why: { 'spot-old-busy': 'life', 'spot-zombie': 'absent' } });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  for (const seed of [1, 2, 3]) {
    test(`seed ${seed} · both engines pass`, async () => {
      const root = mkdtempSync(join(tmpdir(), `sim-spot-life-s${seed}-`));
      try {
        const result = await runSimWorlds({ worldId: 'guardian', only: 'SPOT-LIFE-RETIRE-BUSY', engine: 'both', seed, stateRoot: root,
          runId: `sim-spot-life-s${seed}`, expectBaseFile: null, isolate: 'inline' });
        expect(result.scenarios).toHaveLength(2);
        for (const row of result.scenarios) expect(row).toMatchObject({ scenario: 'SPOT-LIFE-RETIRE-BUSY', actual: 'pass', verdict: 'pass' });
        expect(result.ok).toBe(true);
      } finally { rmSync(root, { recursive: true, force: true }); }
    });
  }
});
