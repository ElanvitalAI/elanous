import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const packRoot = resolve(import.meta.dir, '../../worlds');

test('PREGATE-INFRA-RED-RERUN reruns an infra RED on another host, keeps code RED refused', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'sim-pregate-infra-rerun-'));
  try {
    const out = await runSimWorldPackInProcess({
      world: 'supervisors',
      packRoot,
      only: 'PREGATE-INFRA-RED-RERUN-SUPERVISORS',
      seed: 1,
      engine: 'both',
      expectFile: join(packRoot, 'expect/supervisors/pregate-infra-red-rerun.json'),
      expectBaseFile: null,
      runDir,
    });
    expect(out.rows.map((row) => [row.engine, row.actual, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', 'pass', null],
      ['graph', 'pass', 'pass', null],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});
