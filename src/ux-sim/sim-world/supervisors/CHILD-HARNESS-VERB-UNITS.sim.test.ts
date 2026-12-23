import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
import { childHarnessVerbUnits } from './CHILD-HARNESS-VERB-UNITS.js';

test('the research part rejects a failed remote process after a done receipt', async () => {
  const r = await childHarnessVerbUnits(true);
  expect(r.ok, `${r.reason} ${JSON.stringify(r.observed)}`).toBe(true);
}, 120_000);

test('a child-harness body walks one non-code verb unit to done and hands over its result', async () => {
  const r = await childHarnessVerbUnits();
  expect(r.ok, `${r.reason} ${JSON.stringify(r.observed)}`).toBe(true);
}, 120_000);

test('the SimKit scene supervisors/CHILD-HARNESS-VERB-UNITS is green', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'child-harness-verb-units-'));
  try {
    const result = await runSimKit({
      ref: 'supervisors/CHILD-HARNESS-VERB-UNITS', seeds: [1], engine: 'graph', isolate: 'inline', parent,
      publish: () => null, sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect(result.receipt.verdict, JSON.stringify(result.receipt)).toBe('green');
    expect(result.receipt.scenes).toEqual(['CHILD-HARNESS-VERB-UNITS']);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 120_000);
