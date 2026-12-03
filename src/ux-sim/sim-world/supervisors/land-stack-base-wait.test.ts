// SIM-WORLD supervisors · LAND-STACK-BASE-WAIT (0.4.3 P0) — seeds 1..5 × legacy + graph replay equality.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { simWorldScenarios } from './land-stack-base-wait.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const WORLD = join(PACK_ROOT, 'sim-world-supervisors.yaml');
const EXPECT = join(PACK_ROOT, 'expect/supervisors.json');
const SCENE_ID = 'LAND-STACK-BASE-WAIT';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('LAND-STACK-BASE-WAIT sim-world verification', () => {
  test('scenario list exposes LAND-STACK-BASE-WAIT', () => {
    expect(simWorldScenarios.map((s) => s.id)).toEqual([SCENE_ID]);
  });

  test('LAND-STACK-BASE-WAIT passes across seeds 1..5 and both engines (legacy + graph) with replay equality', async () => {
    const runRoot = mkdtempSync(join(tmpdir(), 'sim-land-stack-wait-pack-'));
    dirs.push(runRoot);
    for (const seed of [1, 2, 3, 4, 5]) {
      const out = await runSimWorldPackInProcess({
        world: 'supervisors',
        only: SCENE_ID,
        seed,
        engine: 'both',
        packRoot: PACK_ROOT,
        expectFile: EXPECT,
        expectBaseFile: null,
        runDir: join(runRoot, `${SCENE_ID}-s${seed}`),
      });
      expect(out.rows).toHaveLength(2);
      const byEngine = new Map(out.rows.map((r) => [r.engine, `${r.actual}:${r.verdict}`]));
      expect(byEngine.get('legacy')).toBe('pass:pass');
      expect(byEngine.get('graph')).toBe('pass:pass');
      expect(byEngine.get('graph')).toBe(byEngine.get('legacy'));
    }
  }, 30_000);

  test('LAND-STACK-BASE-WAIT is registered green in the supervisors world baseline', () => {
    const yaml = readFileSync(WORLD, 'utf8');
    const exp = JSON.parse(readFileSync(EXPECT, 'utf8')) as { entries: Record<string, { expect: string }> };
    expect(yaml).toContain(`id: ${SCENE_ID}`);
    expect(exp.entries[`supervisors/${SCENE_ID}`]?.expect).toBe('green');
  });
});
