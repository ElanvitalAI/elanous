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
const EXPECT_FILE = join(PACK_ROOT, 'expect', 'machine-infra.json');

describe('KIT-HOST-EXEC sim-world conformance', () => {
  test('KIT-HOST-EXEC-RECEIPTS passes across seeds 1–5 and both engines with replay equality', async () => {
    const runRoot = mkdtempSync(join(tmpdir(), 'kit-host-exec-sim-'));
    temps.push(runRoot);
    for (const seed of [1, 2, 3, 4, 5]) { // 출처: 내부 문서 `RFC-ONE-RUNTIME` (5-seed sim requirement)
      const out = await runSimWorldPackInProcess({
        world: 'machine-infra',
        packRoot: PACK_ROOT,
        only: 'KIT-HOST-EXEC-RECEIPTS',
        seed,
        engine: 'both',
        expectFile: EXPECT_FILE,
        expectBaseFile: null,
        runDir: join(runRoot, `s${seed}`),
      });
      expect(out.rows).toHaveLength(2); // 출처: 내부 문서 `RFC-ONE-RUNTIME` (legacy + graph)
      expect(out.rows.map(r => `${r.engine}:${r.actual}:${r.verdict}`)).toEqual([
        'legacy:pass:pass',
        'graph:pass:pass',
      ]);
    }
  });

  test('KIT-HOST-EXEC-RECEIPTS is registered green in sim-world-machine-infra.yaml and expect/machine-infra.json', () => {
    const packYaml = readFileSync(join(PACK_ROOT, 'sim-world-machine-infra.yaml'), 'utf8');
    expect(packYaml).toContain('KIT-HOST-EXEC-RECEIPTS');
    const exp = JSON.parse(readFileSync(EXPECT_FILE, 'utf8')) as { entries: Record<string, { expect: string }> };
    expect(exp.entries['machine-infra/KIT-HOST-EXEC-RECEIPTS']?.expect).toBe('green');
  });
});
