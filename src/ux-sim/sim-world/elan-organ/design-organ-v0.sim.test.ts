import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { resolveSimKitPackRef } from '../../simkit/pack-ref.js';
import { loadSimWorldPack, runSimWorlds } from '../kernel.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const EXPECT_FILE = join(PACK_ROOT, 'expect/elan-organ/design-organ-v0.json');
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('elan-organ/design-organ-v0', () => {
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

      const { outcomes } = JSON.parse(readFileSync(EXPECT_FILE, 'utf8'));
      for (const row of out.scenarios) {
        const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n')
          .map(line => JSON.parse(line));
        expect(events.filter(event => event.kind === 'design-organ.outcomes').map(event => event.data))
          .toEqual([{ actual: outcomes, matches: true }]);
      }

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

  for (const failure of ['unreadable', 'mismatch'] as const) {
    test(`records a regression in both engines for expected outcomes fixture failure: ${failure}`, async () => {
      const stateRoot = mkdtempSync(join(tmpdir(), 'sim-design-organ-v0-negative-'));
      tempDirs.push(stateRoot);
      const { outcomes } = JSON.parse(readFileSync(EXPECT_FILE, 'utf8'));
      const reader: { readFile(path: string, encoding: 'utf8'): Promise<string> } = fs;
      const originalRead = reader.readFile;
      const read = spyOn(reader, 'readFile').mockImplementation(async (path, encoding) => {
        if (path !== EXPECT_FILE) return originalRead(path, encoding);
        if (failure === 'unreadable') throw new Error('Injected expected outcomes read failure');
        return JSON.stringify({
          outcomes: { ...outcomes, formation: { ...outcomes.formation, generation: -1 } },
        });
      });
      try {
        const out = await runSimWorlds({
          worldId: 'elan-organ',
          seed: 1,
          engine: 'both',
          only: 'DESIGN-ORGAN-V0',
          stateRoot,
          runId: `design-organ-v0-${failure}`,
          expectBaseFile: null,
          isolate: 'inline',
        });
        const reason = failure === 'unreadable'
          ? 'Could not read design organ expected outcomes'
          : 'Design organ outcomes differ';
        expect(out.ok).toBe(false);
        expect(out.scenarios.map(row => [row.engine, row.actual, row.verdict, row.observedReason])).toEqual([
          ['legacy', 'fail', 'regression', reason],
          ['graph', 'fail', 'regression', reason],
        ]);
      } finally {
        read.mockRestore();
      }
    });
  }
});
