import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

import { retirementGaps, type RetirementEvidence } from './occam-stale-procs-retire.js';

test('OCCAM-STALE-PROCS-RETIRE requires all PID probes, both receipts and both replacements', () => {
  const evidence: RetirementEvidence = {
    targetPids: [101, 102, 103, 104, 105, 106],
    events: [
      { kind: 'pid-probe', pid: 101, state: 'present' },
      { kind: 'pid-probe', pid: 107, state: 'absent' },
      { kind: 'bootout', unit: 'decision-watch', rc: 0 },
      { kind: 'archive', unit: 'decision-watch', rc: 1 },
      { kind: 'health', unit: 'auditor', healthy: true },
    ],
  };
  expect(retirementGaps(evidence)).toEqual([
    'pid:101', 'pid:102', 'pid:103', 'pid:104', 'pid:105', 'pid:106',
    'archive', 'health:decision-bus',
  ]);
});

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const SHARD_EXPECT = join(
  REPO,
  'src/ux-sim/worlds/expect/supervisors/occam-stale-procs-retire.json',
);

describe('SIM-WORLD shard: supervisors/occam-stale-procs-retire', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    test(`seed ${seed} passes on legacy and graph engines`, async () => {
      const runDir = mkdtempSync(join(tmpdir(), `sim-retirement-s${seed}-`));
      try {
        const out = await runSimWorldPackInProcess({
          world: 'supervisors',
          packRoot: PACK_ROOT,
          only: 'OCCAM-STALE-PROCS-RETIRE',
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
      } finally {
        rmSync(runDir, { recursive: true, force: true });
      }
    });
  }
});
