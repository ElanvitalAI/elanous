import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const SHARD_YAML = join(PACK_ROOT, 'packs/supervisors/goal-main-types-fc956bb5ff54-proof.yaml');
const SHARD_EXPECT = join(PACK_ROOT, 'expect/supervisors/goal-main-types-fc956bb5ff54-proof.json');

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('GOAL-MAIN-TYPES-FC956BB5FF54-PROOF sim-world conformance', () => {
  test('seed 1 passes on graph engine', async () => {
    const runDir = mkdtempSync(join(tmpdir(), 'sim-main-types-fc956bb5ff54-'));
    temps.push(runDir);
    const out = await runSimWorldPackInProcess({
      world: 'supervisors',
      packRoot: PACK_ROOT,
      only: 'GOAL-MAIN-TYPES-FC956BB5FF54-PROOF',
      seed: 1,
      engine: 'graph',
      expectFile: SHARD_EXPECT,
      expectBaseFile: null,
      runDir,
    });
    expect(out.rows.map((r) => `${r.engine}:${r.actual}:${r.verdict}`)).toEqual([
      'graph:pass:pass',
    ]);
  }, 180_000);

  test('GOAL-MAIN-TYPES-FC956BB5FF54-PROOF is registered green in standalone pack & expect shard', () => {
    expect(readFileSync(SHARD_YAML, 'utf8')).toContain('GOAL-MAIN-TYPES-FC956BB5FF54-PROOF');
    const exp = JSON.parse(readFileSync(SHARD_EXPECT, 'utf8')) as { entries: Record<string, { expect: string }> };
    expect(exp.entries['supervisors/GOAL-MAIN-TYPES-FC956BB5FF54-PROOF']?.expect).toBe('green');
  });
});
