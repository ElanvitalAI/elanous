import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
import { simWorldScenarios } from './FU-MAIN-BCEB6EA2D6522BFBE573-REST-REMAINING.js';
import type { SimWorldScenarioContext } from '../types.js';

test('registered DR repair scene exercises backup and golden receipt boundaries', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'dr-repair-scene-'));
  try {
    const { receipt } = await runSimKit({ ref: 'supervisors/FU-MAIN-BCEB6EA2D6522BFBE573-REST-REMAINING', seeds: [1], isolate: 'inline', parent,
      isolationDeps: { lockParent: parent, portFree: async () => true }, publish: () => null, sourceHead: null });
    expect(receipt.scenes).toEqual(['FU-MAIN-BCEB6EA2D6522BFBE573-REST-REMAINING']);
    expect(receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
    expect(receipt.verdict).toBe('green');
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 60_000);

test('DR repair scenario returns a promise for the kernel contract', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'dr-repair-promise-'));
  try {
    const ctx = { universeRoot: parent, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    const outcome = simWorldScenarios[0]!.run(ctx);
    expect(outcome).toBeInstanceOf(Promise);
    expect(await outcome).toEqual({ ok: true });
  } finally { rmSync(parent, { recursive: true, force: true }); }
});
