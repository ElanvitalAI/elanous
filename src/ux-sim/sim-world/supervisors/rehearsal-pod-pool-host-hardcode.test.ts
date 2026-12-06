import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadSimWorldPack, runSimWorldPackInProcess } from '../kernel.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const SHARD_YAML = join(PACK_ROOT, 'packs/supervisors/rehearsal-pod-pool-host-hardcode.yaml');
const SHARD_EXPECT = join(PACK_ROOT, 'expect/supervisors/rehearsal-pod-pool-host-hardcode.json');

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('REHEARSAL-POD-POOL-HOST-HARDCODE sim-world conformance', () => {
  for (const seed of [1, 2, 3, 4, 5]) { // 출처: 내부 문서 `GRAPH-SCHEDULER` (5-seed sim requirement)
    test(`seed ${seed} passes on legacy and graph engines`, async () => {
      const runDir = mkdtempSync(join(tmpdir(), `sim-rehearsal-pod-pool-s${seed}-`));
      temps.push(runDir);
      const out = await runSimWorldPackInProcess({
        world: 'supervisors',
        packRoot: PACK_ROOT,
        only: 'SUP-REHEARSAL-POD-POOL-HOST-HARDCODE',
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

  test('a missing expectation cannot produce a passing verdict', async () => {
    const runDir = mkdtempSync(join(tmpdir(), 'sim-rehearsal-no-expect-'));
    temps.push(runDir);
    const expectFile = join(runDir, 'expect.json');
    writeFileSync(expectFile, JSON.stringify({ schema: 1, entries: {} }));
    const out = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot: PACK_ROOT, only: 'SUP-REHEARSAL-POD-POOL-HOST-HARDCODE',
      seed: 1, engine: 'both', expectFile, expectBaseFile: null, runDir,
    });
    expect(out.rows.map((r) => `${r.engine}:${r.actual}:${r.verdict}`)).toEqual([
      'legacy:pass:unlisted', 'graph:pass:unlisted',
    ]);
  });

  test('SUP-REHEARSAL-POD-POOL-HOST-HARDCODE is registered green in standalone pack & expect shard', () => {
    expect(readFileSync(SHARD_YAML, 'utf8')).toContain('SUP-REHEARSAL-POD-POOL-HOST-HARDCODE');
    expect(loadSimWorldPack('supervisors', PACK_ROOT).scenarios.filter(row => row.id === 'SUP-REHEARSAL-POD-POOL-HOST-HARDCODE')).toEqual([
      { id: 'SUP-REHEARSAL-POD-POOL-HOST-HARDCODE', module: 'src/ux-sim/sim-world/supervisors/rehearsal-pod-pool-host-hardcode.ts' },
    ]);
    const expectJson = JSON.parse(readFileSync(SHARD_EXPECT, 'utf8')) as {
      entries?: Record<string, { expect?: string }>;
    };
    expect(expectJson.entries?.['supervisors/SUP-REHEARSAL-POD-POOL-HOST-HARDCODE']?.expect).toBe('green');
  });
});
