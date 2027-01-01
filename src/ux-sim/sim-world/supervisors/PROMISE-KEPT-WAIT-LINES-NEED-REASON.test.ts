import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

for (const seed of [1, 2, 3]) test(`conditional wait promise seed ${seed}`, async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'conditional-wait-test-'));
  try {
    const result = await runSimWorldPackInProcess({ world: 'supervisors', seed, engine: 'legacy', only: 'PROMISE-KEPT-WAIT-LINES-NEED-REASON', runDir,
      packRoot: SIM_WORLD_PACK_ROOT, expectFile: join(SIM_WORLD_PACK_ROOT, 'sim-world-expect.json'), expectBaseFile: null });
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]?.actual, `scene diagnostic: ${JSON.stringify(result.rows[0])}`).toBe('pass');
    expect(result.rows[0]?.verdict).toBe('pass');
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 60_000);
