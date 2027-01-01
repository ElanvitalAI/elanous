import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { simWorldScenarios } from './FU-MAIN-F802DA143BAD7C0287E9-REST-REMAINING.js';
import type { SimWorldScenarioContext } from '../scenario.js';

test('scenario returns a promise through the real pulse path', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'facts-promise-'));
  try {
    const ctx: SimWorldScenarioContext = {
      world: 'supervisors', scenarioId: 'FU-MAIN-F802DA143BAD7C0287E9-REST-REMAINING',
      seed: 1, engine: 'legacy', universeRoot, recorder: { event() {} },
      random: () => 0, device() { throw new Error('unexpected device'); },
    };
    const result = simWorldScenarios[0]!.run(ctx);
    expect(result).toBeInstanceOf(Promise);
    expect(await result).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

test('no-write alarm scene passes through both simulation engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'facts-window-'));
  const packRoot = resolve(import.meta.dir, '../../worlds');
  try {
    const out = await runSimWorldPackInProcess({ world: 'supervisors', packRoot,
      only: 'FU-MAIN-F802DA143BAD7C0287E9-REST-REMAINING', seed: 1, engine: 'both',
      expectFile: join(packRoot, 'expect/supervisors/fu-main-f802da143bad7c0287e9-rest-remaining.json'),
      expectBaseFile: null, runDir });
    expect(out.rows.map(row => `${row.engine}:${row.actual}:${row.verdict}`)).toEqual(['legacy:pass:pass', 'graph:pass:pass']);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});

test('repair proof runs the real pulse through both simulation engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'facts-repair-proof-'));
  const packRoot = resolve(import.meta.dir, '../../worlds');
  try {
    const out = await runSimWorldPackInProcess({ world: 'supervisors', packRoot,
      only: 'GOAL-LAND-REPAIR-63754-PROOF', seed: 1, engine: 'both',
      expectFile: join(packRoot, 'expect/supervisors/fu-main-f802da143bad7c0287e9-rest-remaining.json'),
      expectBaseFile: null, runDir });
    expect(out.rows.map(row => `${row.engine}:${row.actual}:${row.verdict}`)).toEqual(['legacy:pass:pass', 'graph:pass:pass']);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});
