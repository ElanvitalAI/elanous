import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

const PACK_ROOT = join(import.meta.dir, '..', '..', 'worlds');
const EXPECT_FILE = join(PACK_ROOT, 'expect', 'supervisors', 'trigger-release-readiness.json');

describe('TRIGGER-RELEASE-READINESS sim-world conformance', () => {
  test('TRIG-RELEASE-READINESS passes across seeds 1–5 and both engines', async () => {
    const runRoot = mkdtempSync(join(tmpdir(), 'trig-rel-ready-sim-'));
    temps.push(runRoot);
    for (const seed of [1, 2, 3, 4, 5]) { // 출처: 내부 문서 `GRAPH-SCHEDULER` (5-seed sim requirement)
      const out = await runSimWorldPackInProcess({
        world: 'supervisors',
        packRoot: PACK_ROOT,
        only: 'TRIG-RELEASE-READINESS',
        seed,
        engine: 'both',
        expectFile: EXPECT_FILE,
        expectBaseFile: null,
        runDir: join(runRoot, `s${seed}`),
      });
      expect(out.rows).toHaveLength(2); // 출처: 내부 문서 `GRAPH-SCHEDULER` (legacy + graph)
      expect(out.rows.map(r => `${r.engine}:${r.actual}:${r.verdict}`)).toEqual([
        'legacy:pass:pass',
        'graph:pass:pass',
      ]);
    }
  });

  test('TRIG-RELEASE-READINESS is registered green in supervisors shard pack and expect manifest', () => {
    const packYaml = readFileSync(join(PACK_ROOT, 'packs', 'supervisors', 'trigger-release-readiness.yaml'), 'utf8');
    expect(packYaml).toContain('TRIG-RELEASE-READINESS');
    const exp = JSON.parse(
      readFileSync(join(PACK_ROOT, 'expect', 'supervisors', 'trigger-release-readiness.json'), 'utf8'),
    ) as { entries: Record<string, { expect: string }> };
    expect(exp.entries['supervisors/TRIG-RELEASE-READINESS']?.expect).toBe('green');
  });
});
