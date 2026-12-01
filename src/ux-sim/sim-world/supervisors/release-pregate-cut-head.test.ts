// SIM-WORLD supervisors · RELEASE-PREGATE-CUT-HEAD (0.4.5 P1) — seeds 1–5 × legacy+graph replay equality.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { simWorldScenarios } from './release-pregate-cut-head.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const EXPECT = join(PACK_ROOT, 'sim-world-expect.json');

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('RELEASE-PREGATE-CUT-HEAD sim-world verification', () => {
  test('scenario list is literal', () => {
    expect(simWorldScenarios.map((s) => s.id)).toEqual(['SUP-RELEASE-PREGATE-CUT-HEAD']);
  });

  test('SUP-RELEASE-PREGATE-CUT-HEAD passes across seeds 1..5 on legacy and graph engines', async () => {
    const runRoot = mkdtempSync(join(tmpdir(), 'sim-release-pregate-cut-head-'));
    dirs.push(runRoot);
    for (const seed of [1, 2, 3, 4, 5]) {
      const out = await runSimWorldPackInProcess({
        world: 'supervisors',
        only: 'SUP-RELEASE-PREGATE-CUT-HEAD',
        seed,
        engine: 'both',
        packRoot: PACK_ROOT,
        expectFile: EXPECT,
        expectBaseFile: null,
        runDir: join(runRoot, `s${seed}`),
      });
      expect(out.rows).toHaveLength(2);
      const byEngine = new Map(out.rows.map((r) => [r.engine, `${r.actual}:${r.verdict}`]));
      expect(byEngine.get('legacy'), JSON.stringify(out.rows)).toBe('pass:pass');
      expect(byEngine.get('graph'), JSON.stringify(out.rows)).toBe('pass:pass');
    }
  });
});
