import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const SHARD_YAML = join(PACK_ROOT, 'packs/supervisors/nexus-upgrade-authority-handoff.yaml');
const SHARD_EXPECT = join(PACK_ROOT, 'expect/supervisors/nexus-upgrade-authority-handoff.json');

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('NEXUS-UPGRADE-AUTHORITY-HANDOFF sim-world conformance', () => {
  for (const seed of [1, 2, 3]) { // 출처: goal CONTRACT proof_budget.seeds
    test(`seed ${seed}: predecessor killed right after the switch → warming worker adopts its orphans`, async () => {
      const runDir = mkdtempSync(join(tmpdir(), `sim-nexus-authority-run-s${seed}-`));
      temps.push(runDir);
      const out = await runSimWorldPackInProcess({
        world: 'supervisors',
        packRoot: PACK_ROOT,
        only: 'NEXUS-UPGRADE-AUTHORITY-HANDOFF',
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

  test('NEXUS-UPGRADE-AUTHORITY-HANDOFF is registered green in its pack & expect shard', () => {
    expect(readFileSync(SHARD_YAML, 'utf8')).toContain('NEXUS-UPGRADE-AUTHORITY-HANDOFF');
    const expectJson = JSON.parse(readFileSync(SHARD_EXPECT, 'utf8')) as { entries?: Record<string, { expect?: string }> };
    expect(expectJson.entries?.['supervisors/NEXUS-UPGRADE-AUTHORITY-HANDOFF']?.expect).toBe('green');
  });
});
