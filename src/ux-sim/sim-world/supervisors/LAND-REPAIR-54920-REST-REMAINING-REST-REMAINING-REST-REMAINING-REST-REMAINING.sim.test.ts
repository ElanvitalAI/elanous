import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { runSimWorlds } from '../kernel.js';

test('LAND-REPAIR-54920-REST-REMAINING-REST-REMAINING-REST-REMAINING-REST-REMAINING proves both receipt behaviours on the supervisor door', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-repair-54920-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    const summary = await runSimWorlds({
      worldId: 'supervisors', only: 'LAND-REPAIR-54920-REST-REMAINING-REST-REMAINING-REST-REMAINING-REST-REMAINING', stateRoot,
      runId: 'LAND-REPAIR-54920-REST-REMAINING-REST-REMAINING-REST-REMAINING-REST-REMAINING-test', engine: 'both', seed: 1,
      packRoot, expectFile: join(packRoot, 'expect/supervisors/LAND-REPAIR-54920-REST-REMAINING-REST-REMAINING-REST-REMAINING-REST-REMAINING.json'),
      expectBaseFile: null, isolate: 'inline',
    });
    expect(summary.ok, JSON.stringify(summary.scenarios)).toBe(true);
    expect(summary.scenarios.map(row => [row.engine, row.verdict])).toEqual([
      ['legacy', 'pass'], ['graph', 'pass'],
    ]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 120_000);
