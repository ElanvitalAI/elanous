import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './BROWSER-DEMO-TO-RECIPE-CORRECTION-DIFF.js';

for (const seed of [1, 2]) test(`automatic correction → signed r2 → model-free replay (seed ${seed})`, async () => {
  const events: { name: string; data: unknown }[] = [];
  const ctx = { seed, universeRoot: tmpdir(), recorder: {
    event: (name: string, data: unknown) => events.push({ name, data }),
  } };
  expect(await simWorldScenarios[0]!.run(ctx as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  expect(events.filter(e => e.name === 'recipe').map(e => e.data)).toMatchObject([
    { runId: `correction-${seed}`, revision: 2, rows: 2, modelCalls: 0 },
  ]);
  expect(events.filter(e => e.name === 'correction.expect').map(e => e.data)).toEqual([
    { runId: `correction-${seed}`, scene: 'secret-field correction preserves signed history',
      actual: { unchanged: true, actions: 4 }, expected: { unchanged: true, actions: 4 } },
    { runId: `correction-${seed}`, scene: 'signature mismatch refuses replay before input',
      actual: { actions: 4, rows: 2 }, expected: { actions: 4, rows: 2 } },
  ]);
}, 20000);

// Repeat both seeds through the SimKit universe/receipt boundary, not just the scene function.
for (const repetition of [1, 2, 3]) test(`correction SimKit receipt repetition ${repetition}`, async () => {
  const parent = mkdtempSync(join(tmpdir(), 'correction-simkit-'));
  try {
    const { receipt } = await runSimKit({
      ref: 'browser/BROWSER-DEMO-TO-RECIPE-CORRECTION-DIFF',
      seeds: [1, 2], engine: 'graph', isolate: 'inline', parent,
      parallel: 1, publish: () => null, sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect({ verdict: receipt.verdict, why: receipt.why }).toEqual({ verdict: 'green', why: [] });
    expect(receipt.scenes).toEqual(['BROWSER-DEMO-TO-RECIPE-CORRECTION-DIFF']);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 30_000);
