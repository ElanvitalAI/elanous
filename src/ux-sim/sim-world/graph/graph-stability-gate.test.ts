// SIM-WORLD graph · GRAPH-STABILITY-GATE (0.4.3 P0) — seeds 1–5 × legacy+graph conformance gate.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { simWorldScenarios } from './graph-stability-gate.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const WORLD = join(PACK_ROOT, 'sim-world-graph.yaml');
const EXPECT = join(PACK_ROOT, 'expect/graph.json');
const IDS = [
  'GRAPH-STAB-EDGES-MAP',
  'GRAPH-STAB-FANOUT-RETRY',
  'GRAPH-STAB-RESUME-CAPS',
  'GRAPH-STAB-SUPERVISE-TRIGGER',
] as const;

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'sim-graph-stab-')); dirs.push(d); return d; };

describe('GRAPH-STABILITY-GATE sim-world conformance suite', () => {
  test('scenario list covers all 4 stability gate bundles', () => {
    expect(simWorldScenarios.map(s => s.id)).toEqual([...IDS]);
  });

  test('GRAPH-STAB-* · seeds 1–5 × legacy/graph all green with replay equality', async () => {
    const runRoot = tmp();
    for (const id of IDS) {
      for (const seed of [1, 2, 3, 4, 5]) { // 출처: 내부 문서 `GRAPH-SCHEDULER` (5-seed conformance gate)
        const out = await runSimWorldPackInProcess({
          world: 'graph',
          only: id,
          seed,
          engine: 'both',
          packRoot: PACK_ROOT,
          expectFile: EXPECT,
          expectBaseFile: null,
          runDir: join(runRoot, `${id}-s${seed}`),
        });
        expect(out.rows).toHaveLength(2); // 출처: 내부 문서 `GRAPH-SCHEDULER` (legacy + graph engines)
        const byEngine = new Map(out.rows.map(r => [r.engine, `${r.actual}:${r.verdict}`]));
        expect(byEngine.get('legacy')).toBe('pass:pass');
        expect(byEngine.get('graph')).toBe('pass:pass');
        expect(byEngine.get('graph')).toBe(byEngine.get('legacy'));
      }
    }
  }, 30_000); // 출처: 내부 문서 `GRAPH-SCHEDULER` (4 scenarios x 5 seeds x 2 engines)

  test('all 4 GRAPH-STAB-* scenarios are registered green in sim-world-graph.yaml and expect/graph.json', () => {
    const yaml = readFileSync(WORLD, 'utf8');
    const exp = JSON.parse(readFileSync(EXPECT, 'utf8')) as { entries: Record<string, { expect: string }> };
    for (const id of IDS) {
      expect(yaml).toContain(`id: ${id}`);
      expect(exp.entries[`graph/${id}`]?.expect).toBe('green');
    }
  });
});
