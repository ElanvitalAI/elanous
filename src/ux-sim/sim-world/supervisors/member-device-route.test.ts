import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
for (const [only, shard] of [['MEMBER-DEVICE-BIND-ROUTE', 'member-device-bind-route'], ['MEMBER-ENTITLEMENT-SYNC', 'member-entitlement-sync']]) {
  test(`${only}: HTTP proof through both sim engines`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'member-route-sim-'));
    try {
      const out = await runSimWorldPackInProcess({ world: 'supervisors', packRoot: resolve('src/ux-sim/worlds'), only,
        seed: 1, engine: 'both', expectFile: resolve(`src/ux-sim/worlds/expect/supervisors/${shard}.json`), expectBaseFile: null, runDir: dir });
      expect(out.rows.map(r => `${r.engine}:${r.actual}:${r.verdict}`)).toEqual(['legacy:pass:pass', 'graph:pass:pass']);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 60000);
}
