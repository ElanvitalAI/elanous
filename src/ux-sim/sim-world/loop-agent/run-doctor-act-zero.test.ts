import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const SHARD_YAML = join(PACK_ROOT, 'packs/loop-agent/run-doctor-act-zero.yaml');
const SHARD_EXPECT = join(PACK_ROOT, 'expect/loop-agent/run-doctor-act-zero.json');

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('RUN-DOCTOR-ACT-ZERO-1 sim-world conformance', () => {
  test('seed 1 passes on legacy and graph engines', async () => {
    const runDir = mkdtempSync(join(tmpdir(), 'sim-rd-act-zero-s1-'));
    temps.push(runDir);
    const out = await runSimWorldPackInProcess({
      world: 'loop-agent',
      packRoot: PACK_ROOT,
      only: 'RUN-DOCTOR-ACT-ZERO',
      seed: 1,
      engine: 'both',
      expectFile: SHARD_EXPECT,
      expectBaseFile: null,
      runDir,
    });
    if (out.rows.some((r) => r.actual !== 'pass')) throw new Error(JSON.stringify(out.rows, null, 2));
    expect(out.rows.map((r) => `${r.engine}:${r.actual}:${r.verdict}`)).toEqual([
      'legacy:pass:pass',
      'graph:pass:pass',
    ]);
  }, 30_000);

  test('RUN-DOCTOR-ACT-ZERO is registered green in its own pack and expect shard', () => {
    expect(readFileSync(SHARD_YAML, 'utf8')).toContain('RUN-DOCTOR-ACT-ZERO');
    const exp = JSON.parse(readFileSync(SHARD_EXPECT, 'utf8')) as { entries: Record<string, { expect: string }> };
    expect(exp.entries['loop-agent/RUN-DOCTOR-ACT-ZERO']?.expect).toBe('green');
  });
});
