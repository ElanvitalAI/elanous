import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { namedResult } from './GOAL-FU-MAIN-C47FE8C75AD0596E663A-PROOF.js';

test('proof scene executes the named check and repair-removal mutation', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'slot-recovery-proof-'));
  try {
    const result = await runSimWorldPackInProcess({
      world: 'supervisors', seed: 1, engine: 'graph',
      only: 'GOAL-FU-MAIN-C47FE8C75AD0596E663A-PROOF', runDir,
      packRoot: SIM_WORLD_PACK_ROOT,
      expectFile: join(SIM_WORLD_PACK_ROOT, 'sim-world-expect.json'), expectBaseFile: null,
    });
    expect(result.rows, JSON.stringify(result.rows)).toHaveLength(1);
    expect(result.rows[0]?.verdict, JSON.stringify(result.rows)).toBe('pass');
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 60000);

test('missing, timed out, and malformed test results are never success', () => {
  expect(namedResult(null, '', 'pass')).toBe(false);
  expect(namedResult(0, '', 'pass')).toBe(false);
  expect(namedResult(1, '0 pass\n1 fail', 'fail')).toBe(false);
});
