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

  for (const seed of [1, 2, 3, 4, 5]) {
    test(`SUP-RELEASE-PREGATE-CUT-HEAD seed ${seed} passes on legacy and graph engines`, async () => {
      const runDir = mkdtempSync(join(tmpdir(), `sim-release-pregate-cut-head-s${seed}-`));
      dirs.push(runDir);
      const out = await runSimWorldPackInProcess({
        world: 'supervisors',
        only: 'SUP-RELEASE-PREGATE-CUT-HEAD',
        seed,
        engine: 'both',
        packRoot: PACK_ROOT,
        expectFile: EXPECT,
        expectBaseFile: null,
        runDir,
      });
      expect(out.rows).toHaveLength(2);
      const byEngine = new Map(out.rows.map((r) => [r.engine, `${r.actual}:${r.verdict}`]));
      expect(byEngine.get('legacy'), JSON.stringify(out.rows)).toBe('pass:pass');
      expect(byEngine.get('graph'), JSON.stringify(out.rows)).toBe('pass:pass');
    });
  }
});

test('RELEASE-PREGATE-RECEIPT-SYNC-MISMATCH reaches the done-when in both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'sim-release-pregate-receipt-sync-'));
  dirs.push(runDir);
  const out = await runSimWorldPackInProcess({
    world: 'supervisors',
    only: 'SUP-RELEASE-PREGATE-RECEIPT-SYNC-MISMATCH',
    seed: 1,
    engine: 'both',
    packRoot: PACK_ROOT,
    expectFile: EXPECT,
    expectBaseFile: null,
    runDir,
  });
  expect(out.rows.map((row) => [row.engine, row.actual, row.verdict]).sort(), JSON.stringify(out.rows)).toEqual([
    ['graph', 'pass', 'pass'],
    ['legacy', 'pass', 'pass'],
  ]);
}, 60_000); // Two engines can each spend up to 30 seconds in the Python probe.
