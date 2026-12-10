import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const SHARD_YAML = join(PACK_ROOT, 'packs/supervisors/els-claude-op-pane-proof.yaml');
const SHARD_EXPECT = join(PACK_ROOT, 'expect/supervisors/els-claude-op-pane-proof.json');
const LX3_YAML = join(PACK_ROOT, 'packs/supervisors/els-linux-pane-token-proof-3.yaml');
const LX3_EXPECT = join(PACK_ROOT, 'expect/supervisors/els-linux-pane-token-proof-3.json');

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('ELS-CLAUDE-OP-PANE-PROOF sim-world conformance', () => {
  for (const seed of [1, 2, 3, 4, 5]) { // 출처: 내부 문서 `GRAPH-SCHEDULER` (5-seed sim requirement)
    test(`seed ${seed} passes on legacy and graph engines`, async () => {
      const runDir = mkdtempSync(join(tmpdir(), `sim-els-cop-s${seed}-`));
      temps.push(runDir);
      const out = await runSimWorldPackInProcess({
        world: 'supervisors',
        packRoot: PACK_ROOT,
        only: 'ELS-CLAUDE-OP-PANE-PROOF',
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

  test('ELS-CLAUDE-OP-PANE-PROOF is registered green in standalone pack & expect shard', () => {
    expect(readFileSync(SHARD_YAML, 'utf8')).toContain('ELS-CLAUDE-OP-PANE-PROOF');
    const exp = JSON.parse(readFileSync(SHARD_EXPECT, 'utf8')) as { entries: Record<string, { expect: string }> };
    expect(exp.entries['supervisors/ELS-CLAUDE-OP-PANE-PROOF']?.expect).toBe('green');
  });
});

describe('ELS-LINUX-PANE-TOKEN-PROOF-3 sim-world conformance', () => {
  for (const seed of [1, 2, 3, 4, 5]) { // 출처: 내부 문서 `GRAPH-SCHEDULER` (5-seed sim requirement)
    test(`seed ${seed} passes synthetic Linux peer-credential and process-start events on legacy and graph engines`, async () => {
      const runDir = mkdtempSync(join(tmpdir(), `sim-els-lx3-s${seed}-`));
      temps.push(runDir);
      const out = await runSimWorldPackInProcess({
        world: 'supervisors',
        packRoot: PACK_ROOT,
        only: 'ELS-LINUX-PANE-TOKEN-PROOF-3',
        seed,
        engine: 'both',
        expectFile: LX3_EXPECT,
        expectBaseFile: null,
        runDir,
      });
      expect(out.rows.map((r) => `${r.engine}:${r.actual}:${r.verdict}`)).toEqual([
        'legacy:pass:pass',
        'graph:pass:pass',
      ]);
    });
  }

  test('ELS-LINUX-PANE-TOKEN-PROOF-3 is registered green in standalone pack & expect shard', () => {
    expect(readFileSync(LX3_YAML, 'utf8')).toContain('ELS-LINUX-PANE-TOKEN-PROOF-3');
    const exp = JSON.parse(readFileSync(LX3_EXPECT, 'utf8')) as { entries: Record<string, { expect: string }> };
    expect(exp.entries['supervisors/ELS-LINUX-PANE-TOKEN-PROOF-3']?.expect).toBe('green');
  });
});
