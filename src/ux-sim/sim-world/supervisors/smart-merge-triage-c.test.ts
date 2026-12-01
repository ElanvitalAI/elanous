// SIM-WORLD supervisors · SMART-MERGE-TRIAGE-C-WIRE (0.4.2 P0) — seeds 1–5 × legacy+graph replay equality.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { simWorldScenarios } from './smart-merge-triage-c.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const EXPECT = join(PACK_ROOT, 'sim-world-expect.json');
const IDS = ['SMART-MERGE-TRIAGE-C-LADDER'] as const;

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('SMART-MERGE-TRIAGE-C-WIRE sim-world verification', () => {
  test('scenario list is literal', () => {
    expect(simWorldScenarios.map(s => s.id)).toEqual([...IDS]);
  });

  test('SMART-MERGE-TRIAGE-C-LADDER · seeds 1–5 × legacy/graph green with replay equality', async () => {
    const runRoot = mkdtempSync(join(tmpdir(), 'sim-sm-triage-c-'));
    dirs.push(runRoot);
    for (const id of IDS) {
      for (const seed of [1, 2, 3, 4, 5]) {
        const out = await runSimWorldPackInProcess({
          world: 'supervisors',
          only: id,
          seed,
          engine: 'both',
          packRoot: PACK_ROOT,
          expectFile: EXPECT,
          expectBaseFile: null,
          runDir: join(runRoot, `${id}-s${seed}`),
        });
        expect(out.rows).toHaveLength(2);
        const byEngine = new Map(out.rows.map(r => [r.engine, `${r.actual}:${r.verdict}`]));
        expect(byEngine.get('legacy')).toBe('pass:pass');
        expect(byEngine.get('graph')).toBe('pass:pass');
        expect(byEngine.get('graph')).toBe(byEngine.get('legacy'));
      }
    }
  });
});
