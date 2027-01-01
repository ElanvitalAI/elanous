import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const id = 'LAND-62579-ROOM-DISK-REST';
const existingId = 'ROOM-READS-THE-WORK-DISK-REST-REMAINING';
const contractId = 'LAND-REPAIR-62579-C2';

test('LAND-REPAIR-62579-1 room-disk scene and main rest alias pass both supervisor engines', async () => {
  const packRoot = resolve(import.meta.dir, '../../worlds');
  const packPath = join(packRoot, 'packs/supervisors/land-62579-room-disk-rest.yaml');
  const expectPath = join(packRoot, 'expect/supervisors/land-62579-room-disk-rest.json');
  expect(Bun.YAML.parse(readFileSync(packPath, 'utf8'))).toEqual({
    schema: 1,
    world: 'supervisors',
    scenarios: [{ id, module: 'src/ux-sim/sim-world/supervisors/land-62579-room-disk-rest.ts' }],
  });
  expect(JSON.parse(readFileSync(expectPath, 'utf8')).entries[`supervisors/${id}`].expect).toBe('green');

  const root = mkdtempSync(join(tmpdir(), 'land-62579-room-disk-rest-'));
  try {
    const repaired = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot, only: id, seed: 1, engine: 'both',
      expectFile: expectPath, expectBaseFile: null, runDir: join(root, 'repair'),
    });
    expect(repaired.rows.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);

    const mainExpectPath = join(packRoot, 'expect/supervisors/ROOM-READS-THE-WORK-DISK-REST-REMAINING.json');
    const preserved = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot, only: existingId, seed: 1, engine: 'both',
      expectFile: mainExpectPath, expectBaseFile: null, runDir: join(root, 'preserved'),
    });
    expect(preserved.rows.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);

    const contractExpectPath = join(packRoot, 'expect/supervisors/land-repair-62579-c2.json');
    const contract = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot, only: contractId, seed: 1, engine: 'both',
      expectFile: contractExpectPath, expectBaseFile: null, runDir: join(root, 'contract'),
    });
    expect(contract.rows.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 240_000);
