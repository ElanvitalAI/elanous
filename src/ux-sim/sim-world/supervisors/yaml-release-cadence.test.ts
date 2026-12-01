// SIM-WORLD supervisors · YAML-RELEASE-CADENCE-DEF (0.4.3 P1) — seeds 1–5 × legacy+graph replay equality.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { simWorldScenarios } from './yaml-release-cadence.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const WORLD = join(PACK_ROOT, 'sim-world-supervisors.yaml');
const EXPECT = join(PACK_ROOT, 'expect/supervisors.json');
const IDS = ['YAML-RELEASE-CADENCE-CLOCK', 'YAML-RELEASE-CADENCE-FAULTS'] as const;

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'sim-yaml-cadence-')); dirs.push(d); return d; };

describe('YAML-RELEASE-CADENCE-DEF sim-world verification', () => {
  test('scenario list is literal', () => {
    expect(simWorldScenarios.map(s => s.id)).toEqual([...IDS]);
  });

  test('YAML-RELEASE-CADENCE-CLOCK & YAML-RELEASE-CADENCE-FAULTS · seeds 1–5 × legacy/graph green with replay equality', async () => {
    const runRoot = tmp();
    for (const id of IDS) {
      for (const seed of [1, 2, 3, 4, 5]) { // 출처: 내부 문서 `YAML-SYSTEM` §7 (5-seed sim verification)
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
        expect(out.rows).toHaveLength(2); // 출처: 내부 문서 `YAML-SYSTEM` §7 (legacy + graph engines)
        const byEngine = new Map(out.rows.map(r => [r.engine, `${r.actual}:${r.verdict}`]));
        expect(byEngine.get('legacy')).toBe('pass:pass');
        expect(byEngine.get('graph')).toBe('pass:pass');
        expect(byEngine.get('graph')).toBe(byEngine.get('legacy'));
      }
    }
  });

  test('YAML-RELEASE-CADENCE-CLOCK & YAML-RELEASE-CADENCE-FAULTS are registered green in the real world baseline', () => {
    const yaml = readFileSync(WORLD, 'utf8');
    const exp = JSON.parse(readFileSync(EXPECT, 'utf8')) as { entries: Record<string, { expect: string }> };
    for (const id of IDS) {
      expect(yaml).toContain(`id: ${id}`);
      expect(exp.entries[`supervisors/${id}`]?.expect).toBe('green');
    }
  });
});
