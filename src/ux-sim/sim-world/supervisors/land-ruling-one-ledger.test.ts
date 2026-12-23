import { expect, test } from 'bun:test';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { runSimWorldPackInProcess } from '../kernel.js';

const repo = resolve(import.meta.dir, '../../../..');
test('LAND-RULING-ONE-LEDGER enters both landing lines through one ledger', async () => {
  const result = await runSimWorldPackInProcess({
    world: 'supervisors',
    packRoot: join(repo, 'src/ux-sim/worlds'),
    only: 'LAND-RULING-ONE-LEDGER',
    seed: 1,
    engine: 'both',
    expectFile: join(repo, 'src/ux-sim/worlds/expect/supervisors/land-ruling-one-ledger.json'),
    expectBaseFile: null,
    runDir: join(tmpdir(), 'land-ruling-one-ledger-scene'),
  });
  expect(result.rows.map(row => `${row.engine}:${row.actual}:${row.verdict}`)).toEqual(['legacy:pass:pass', 'graph:pass:pass']);
});
