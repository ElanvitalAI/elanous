// HOT-FILE-SPLIT-SIM-WORLD-SUPERVISORS-2CF625 under bun test (seeds 1–3 · both engines) — the supervisors world monolith split
// into responsibility shards keeps every id → module row; a dropped or re-pointed row in a split shard turns the scene red.
import { describe, expect, test } from 'bun:test';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { checkSupervisorsSplit, HOT_SPLIT_SUPERVISORS_CELL, loadHotSplitSupervisorsFixture } from './hot-split-sim-world-supervisors.js';

const repairProof = 'GOAL-LAND-REPAIR-45796-PROOF';
const fixture = loadHotSplitSupervisorsFixture();
const seeded = (seed: number) => { let s = seed; return () => ((s = (s * 48271) % 2147483647) / 2147483647); };

describe(HOT_SPLIT_SUPERVISORS_CELL, () => {
  test('registered in the supervisors pack with a green expectation shard', () => {
    expect(loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT).scenarios.filter(row => row.id === HOT_SPLIT_SUPERVISORS_CELL)).toHaveLength(1);
  });

  test('the real pack: ≥ min split shards · same id → module map as the one-file layout', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hot-split-sup-'));
    try {
      const { outcome, receipt } = checkSupervisorsSplit(SIM_WORLD_PACK_ROOT, dir, seeded(7), fixture);
      expect(outcome).toEqual({ ok: true });
      expect(receipt!.splitModules.length).toBeGreaterThanOrEqual(fixture.min_split_modules);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test('E1 red cases: no split shards (origin/main shape) · a row in two files · a split shard naming the monolith', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hot-split-sup-mut-'));
    try {
      const root = join(dir, 'worlds');
      cpSync(SIM_WORLD_PACK_ROOT, root, { recursive: true });
      const shardDir = join(root, 'packs', fixture.world);
      const split = readdirSync(shardDir).filter(name => name.startsWith(fixture.split_prefix)).sort();
      const victim = join(shardDir, split[0]!);
      const original = readFileSync(victim, 'utf8');
      // a row in two files → the loader refuses the pack
      const row = original.split('\n').find(line => line.includes('module: '))!;
      writeFileSync(join(root, fixture.monolith), `${readFileSync(join(root, fixture.monolith), 'utf8')}${row}\n`);
      expect(checkSupervisorsSplit(root, join(dir, 'u1'), seeded(1), fixture).outcome).toMatchObject({ ok: false, reason: 'pack-load' });
      cpSync(join(SIM_WORLD_PACK_ROOT, fixture.monolith), join(root, fixture.monolith));
      // a split shard that names the monolith → cycle
      writeFileSync(victim, `${original}see: ${fixture.monolith}\n`);
      expect(checkSupervisorsSplit(root, join(dir, 'u2'), seeded(1), fixture).outcome).toMatchObject({ ok: false, reason: 'split-cycle' });
      // no split shards at all → red
      for (const name of split) rmSync(join(shardDir, name));
      expect(checkSupervisorsSplit(root, join(dir, 'u3'), seeded(1), fixture).outcome).toMatchObject({ ok: false, reason: 'split-modules' });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  for (const [scenario, seed] of [
    [HOT_SPLIT_SUPERVISORS_CELL, 1],
    [HOT_SPLIT_SUPERVISORS_CELL, 2],
    [HOT_SPLIT_SUPERVISORS_CELL, 3],
    [repairProof, 1],
  ] as const) {
    test(`${scenario} · seed ${seed} · both engines pass`, async () => {
      const root = mkdtempSync(join(tmpdir(), `hot-split-sup-s${seed}-`));
      try {
        const result = await runSimWorlds({
          worldId: 'supervisors', only: scenario, engine: 'both', seed,
          stateRoot: root, runId: `hot-split-sup-s${seed}`, expectBaseFile: null, isolate: 'inline',
        });
        expect(result.scenarios.map(row => [row.scenario, row.actual, row.verdict])).toEqual([
          [scenario, 'pass', 'pass'],
          [scenario, 'pass', 'pass'],
        ]);
        expect(result.ok).toBe(true);
      } finally { rmSync(root, { recursive: true, force: true }); }
    }, 30_000);
  }
});
