import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './FU-MAIN-CC987193BF43824B2B05-REST-REMAINING.js';

test('receipt scene returns a promise as required by the kernel contract', async () => {
  const ctx = { recorder: { event() {} } } as unknown as SimWorldScenarioContext;
  const result = simWorldScenarios[0]!.run(ctx);
  expect(result).toBeInstanceOf(Promise);
  expect(await result).toEqual({ ok: true });
}, 60000);

test('receipt scene runs through both engines', async () => {
  const root = resolve(import.meta.dir, '../../worlds');
  const runDir = mkdtempSync(join(tmpdir(), 'receipt-scene-test-'));
  try {
    const out = await runSimWorldPackInProcess({ world: 'supervisors', packRoot: root, only: 'FU-MAIN-CC987193BF43824B2B05-REST-REMAINING', seed: 1, engine: 'both', expectFile: join(root, 'expect/supervisors/FU-MAIN-CC987193BF43824B2B05-REST-REMAINING.json'), expectBaseFile: null, runDir });
    expect(out.rows.map(row => `${row.engine}:${row.actual}:${row.verdict}`)).toEqual(['legacy:pass:pass', 'graph:pass:pass']);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 60000);
