// SIM-WORLD supervisors · HOST-MAINT-WINDOW-CADENCE (0.4.6 P1) — seeds 1–5 × legacy+graph replay equality.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { simWorldScenarios } from './host-maint-window-cadence.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const WORLD = join(PACK_ROOT, 'sim-world-supervisors.yaml');
const EXPECT = join(PACK_ROOT, 'expect/supervisors.json');
const IDS = ['SUP-HOST-MAINT-WEEK', 'SUP-HOST-MAINT-FAULTS'] as const;

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'sim-host-maint-')); dirs.push(d); return d; };

describe('HOST-MAINT-WINDOW-CADENCE sim-world verification', () => {
  test('scenario list is literal', () => {
    expect(simWorldScenarios.map((s) => s.id)).toEqual([...IDS]);
  });

  test('SUP-HOST-MAINT-WEEK & SUP-HOST-MAINT-FAULTS · seeds 1–5 × legacy/graph green with replay equality', async () => {
    const runRoot = tmp();
    for (const id of IDS) {
      for (const seed of [1, 2, 3, 4, 5]) { // Source: #41287 standard 5-seed supervisor sim-world verification.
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
        expect(out.rows).toHaveLength(2); // Source: #41287 legacy + graph engine parity requirement.
        const byEngine = new Map(out.rows.map((r) => [r.engine, `${r.actual}:${r.verdict}`]));
        expect(byEngine.get('legacy')).toBe('pass:pass');
        expect(byEngine.get('graph')).toBe('pass:pass');
        expect(byEngine.get('graph')).toBe(byEngine.get('legacy'));
      }
    }
  }, 30_000); // Source: #41287 allowance for 20 in-process sim-world runs + isolated SQLite MsgStore on loaded gate hosts.

  test('SUP-HOST-MAINT-WEEK & SUP-HOST-MAINT-FAULTS are registered green in the real world baseline', () => {
    const yaml = readFileSync(WORLD, 'utf8');
    const exp = JSON.parse(readFileSync(EXPECT, 'utf8')) as { entries: Record<string, { expect: string }> };
    for (const id of IDS) {
      expect(yaml).toContain(`id: ${id}`);
      expect(exp.entries[`supervisors/${id}`]?.expect).toBe('green');
    }
  });
});
