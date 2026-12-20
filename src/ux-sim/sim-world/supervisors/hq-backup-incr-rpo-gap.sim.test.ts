import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const SHARD_YAML = join(PACK_ROOT, 'packs/supervisors/HQ-BACKUP-INCR-SCHEDULE-RPO-GAP.yaml');
const SHARD_EXPECT = join(PACK_ROOT, 'expect/supervisors/HQ-BACKUP-INCR-SCHEDULE-RPO-GAP.json');

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('HQ-BACKUP-INCR-SCHEDULE-RPO-GAP sim-world conformance', () => {
  for (const seed of [1, 2, 3, 4, 5]) { // 출처: cell criterion 571ff8a1c058 · 판정 집사 반송 #456815 보강
    test(`seed ${seed} passes on legacy and graph engines`, async () => {
      const runDir = mkdtempSync(join(tmpdir(), `sim-hq-backup-rpo-s${seed}-`));
      temps.push(runDir);
      const out = await runSimWorldPackInProcess({
        world: 'supervisors',
        packRoot: PACK_ROOT,
        only: 'HQ-BACKUP-INCR-SCHEDULE-RPO-GAP',
        seed,
        engine: 'both',
        expectFile: SHARD_EXPECT,
        expectBaseFile: null,
        runDir,
      });
      expect(out.rows.map((r) => `${r.engine}:${r.actual}:${r.verdict}`)).toEqual([
        'legacy:pass:pass',
        'graph:pass:pass',
      ]);
    });
  }

  test('HQ-BACKUP-INCR-SCHEDULE-RPO-GAP is registered green in standalone pack & expect shard', () => {
    expect(readFileSync(SHARD_YAML, 'utf8')).toContain('HQ-BACKUP-INCR-SCHEDULE-RPO-GAP');
    const exp = JSON.parse(readFileSync(SHARD_EXPECT, 'utf8')) as { entries: Record<string, { expect: string }> };
    expect(exp.entries['supervisors/HQ-BACKUP-INCR-SCHEDULE-RPO-GAP']?.expect).toBe('green');
  });
});
