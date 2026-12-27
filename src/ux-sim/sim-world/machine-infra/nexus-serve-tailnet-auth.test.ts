import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { parse } from 'yaml';
import { resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('Nexus Serve authorization passes on both SimKit engines', async () => {
  const runDir = mkdtempSync('/tmp/nexus-serve-sim-');
  try {
    const result = await runSimWorldPackInProcess({
      world: 'ops',
      packRoot: resolve(import.meta.dir, '../../worlds'),
      only: 'NEXUS-SERVE-TAILNET-AUTH',
      seed: 1,
      engine: 'both',
      expectFile: resolve(import.meta.dir, '../../worlds/sim-world-expect.json'),
      expectBaseFile: null,
      runDir,
    });
    expect(result.rows.map(row => [row.engine, row.actual, row.observedReason])).toEqual([
      ['legacy', 'pass', null],
      ['graph', 'pass', null],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});

test('machine-infra leaves Nexus scenarios to the ops pack owner', () => {
  const machinePack = parse(readFileSync(resolve(import.meta.dir, '../../worlds/sim-world-machine-infra.yaml'), 'utf8')) as { scenarios: Array<{ id: string }> };
  const opsPack = parse(readFileSync(resolve(import.meta.dir, '../../worlds/packs/ops/nexus-serve-tailnet-auth.yaml'), 'utf8')) as { scenarios: Array<{ id: string }> };
  const opsIds = new Set(opsPack.scenarios.map(row => row.id));
  expect(machinePack.scenarios.filter(row => opsIds.has(row.id))).toEqual([]);
});
