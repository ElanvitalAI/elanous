import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { resolveSimKitPackRef } from '../../simkit/pack-ref.js';
import { loadSimWorldPack, runSimWorlds } from '../kernel.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('DESIGN-ORGAN-V0-3 per-slug pack loading', () => {
  test('elan-organ/design-organ-v0 loads directly as a per-slug shard without a shared world index', () => {
    expect(existsSync(join(PACK_ROOT, 'sim-world-elan-organ.yaml'))).toBe(false);
    const ref = resolveSimKitPackRef('elan-organ/design-organ-v0', { packRoot: PACK_ROOT });
    expect(ref).toEqual({
      ref: 'elan-organ/design-organ-v0',
      world: 'elan-organ',
      scenes: ['DESIGN-ORGAN-V0'],
      kind: 'shard',
    });
    const pack = loadSimWorldPack('elan-organ', PACK_ROOT);
    expect(pack.scenarios).toContainEqual({
      id: 'DESIGN-ORGAN-V0',
      module: 'src/ux-sim/sim-world/elan-organ/design-organ-v0.ts',
    });
  });

  for (const seed of [1, 2, 3, 4, 5]) { // 출처: 내부 문서 `GRAPH-SCHEDULER` (5-seed sim requirement)
    test(`elan-organ/DESIGN-ORGAN-V0-PACK and DESIGN-ORGAN-V0 pass on seed ${seed}`, async () => {
      const stateRoot = mkdtempSync(join(tmpdir(), `sim-design-organ-v0-s${seed}-`));
      tempDirs.push(stateRoot);
      const out = await runSimWorlds({
        worldId: 'elan-organ',
        seed,
        engine: 'both',
        only: 'DESIGN-ORGAN-V0',
        stateRoot,
        runId: `design-organ-v0-s${seed}`,
        expectBaseFile: null,
        isolate: 'inline',
      });
      expect(out.scenarios.map((r) => [r.engine, r.scenario, r.verdict, r.observedReason])).toEqual([
        ['legacy', 'DESIGN-ORGAN-V0', 'pass', null],
        ['graph', 'DESIGN-ORGAN-V0', 'pass', null],
      ]);

      const packOut = await runSimWorlds({
        worldId: 'elan-organ',
        seed,
        engine: 'both',
        only: 'DESIGN-ORGAN-V0-PACK',
        stateRoot,
        runId: `design-organ-v0-pack-s${seed}`,
        expectBaseFile: null,
        isolate: 'inline',
      });
      expect(packOut.scenarios.map((r) => [r.engine, r.scenario, r.verdict, r.observedReason])).toEqual([
        ['legacy', 'DESIGN-ORGAN-V0-PACK', 'pass', null],
        ['graph', 'DESIGN-ORGAN-V0-PACK', 'pass', null],
      ]);
    });
  }
});
