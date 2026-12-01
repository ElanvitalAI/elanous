import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const SCENARIOS = ['SUP-MEMORY-BACKFILL-CROWN'] as const;
const SEEDS = [1, 2, 3, 4, 5] as const;
const WORLDS_DIR = join(import.meta.dir, '../../worlds');

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('MEMORY-BACKFILL-CROWN sim-world verification', () => {
  test('scenario list is literal', () => {
    expect(SCENARIOS).toEqual(['SUP-MEMORY-BACKFILL-CROWN']);
  });

  test('SUP-MEMORY-BACKFILL-CROWN passes across seeds 1..5 on legacy and graph engines', async () => {
    const runRoot = mkdtempSync(join(tmpdir(), 'sim-memory-backfill-crown-'));
    dirs.push(runRoot);
    for (const seed of SEEDS) {
      const out = await runSimWorldPackInProcess({
        world: 'supervisors',
        only: SCENARIOS[0],
        engine: 'both',
        seed,
        expectFile: join(WORLDS_DIR, 'sim-world-expect.json'),
        expectBaseFile: null,
        packRoot: WORLDS_DIR,
        runDir: join(runRoot, `s${seed}`),
      });
      expect(out.rows).toHaveLength(2);
      const byEngine = new Map(out.rows.map((r) => [r.engine, `${r.actual}:${r.verdict}`]));
      expect(byEngine.get('legacy'), JSON.stringify(out.rows)).toBe('pass:pass');
      expect(byEngine.get('graph'), JSON.stringify(out.rows)).toBe('pass:pass');
    }
  }, 60_000); // Source: #41252 5 seeds x 2 engines in-process supervisor pack headroom on loaded remote gate hosts.
});
