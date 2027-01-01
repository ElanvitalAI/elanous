import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SIM_WORLD_PACK_ROOT, runSimWorldPackInProcess } from '../kernel.js';

for (const engine of ['legacy', 'graph'] as const) {
  test(`deadline remaining scene runs through the ${engine} pack`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'deadline-remaining-'));
    try {
      const result = await runSimWorldPackInProcess({ world: 'supervisors', seed: 1, engine,
        only: 'FU-MAIN-BB7142457A6F7D4AC7B0-REST-REMAINING', runDir: root,
        packRoot: SIM_WORLD_PACK_ROOT, expectFile: join(SIM_WORLD_PACK_ROOT, 'sim-world-expect.json'), expectBaseFile: null });
      expect(result.rows, JSON.stringify(result.rows)).toHaveLength(1);
      expect(result.rows[0]!.verdict, JSON.stringify(result.rows)).toBe('pass');
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 60_000);
}
