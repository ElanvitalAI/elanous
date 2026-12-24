import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-FU-MAIN-E3F3C9491E2703D45AFC-PROOF.js';

test('the focused recovery test and real conductor retry and harvest paths pass', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'fu-main-proof-'));
  try {
    const ctx = { universeRoot, seed: 1, scenarioId: 'fu-main-proof', recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 30000);

test('the supervisor pack discovers the scene and its green expectation', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'fu-main-pack-'));
  try {
    const { rows } = await runSimWorldPackInProcess({ world: 'supervisors', seed: 1, engine: 'both',
      only: 'GOAL-FU-MAIN-E3F3C9491E2703D45AFC-PROOF', runDir,
      packRoot: join(import.meta.dir, '../../worlds'), expectFile: join(import.meta.dir, '../../worlds/sim-world-expect.json'), expectBaseFile: null });
    expect(rows.map(row => [row.engine, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', null], ['graph', 'pass', null],
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 30000);
