// SIM-WORLD supervisors · HAND-RAISE-ZERO-BY-DESIGN (0.4.5 P0) — seeds 1–5 × legacy+graph replay equality.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { simWorldScenarios } from './hand-raise-autopsy.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const EXPECT = join(PACK_ROOT, 'sim-world-expect.json');

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('HAND-RAISE-ZERO-BY-DESIGN sim-world verification', () => {
  test('scenario list is literal', () => {
    expect(simWorldScenarios.map((s) => s.id)).toEqual(['SUP-HAND-RAISE-AUTOPSY']);
  });

  test('SUP-HAND-RAISE-AUTOPSY passes across seeds 1..5 (all 5 root causes) on legacy and graph engines', async () => {
    const runRoot = mkdtempSync(join(tmpdir(), 'sim-hand-raise-autopsy-'));
    dirs.push(runRoot);
    for (const seed of [1, 2, 3, 4, 5]) {
      const out = await runSimWorldPackInProcess({
        world: 'supervisors',
        only: 'SUP-HAND-RAISE-AUTOPSY',
        seed,
        engine: 'both',
        packRoot: PACK_ROOT,
        expectFile: EXPECT,
        expectBaseFile: null,
        runDir: join(runRoot, `s${seed}`),
      });
      expect(out.rows).toHaveLength(2);
      const byEngine = new Map(out.rows.map((r) => [r.engine, `${r.actual}:${r.verdict}`]));
      expect(byEngine.get('legacy')).toBe('pass:pass');
      expect(byEngine.get('graph')).toBe('pass:pass');
    }
  });
});
