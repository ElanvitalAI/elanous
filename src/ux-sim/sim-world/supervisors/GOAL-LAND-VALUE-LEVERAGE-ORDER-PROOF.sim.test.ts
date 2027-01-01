import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test.each(['GOAL-LAND-VALUE-LEVERAGE-ORDER-PROOF', 'REBUILD-PR-64676-PROOF'])('GREEN leverage order and departure: %s', async (ref) => {
  const parent = mkdtempSync(join(tmpdir(), 'train-leverage-'));
  try {
    const result = await runSimKit({
      ref: `supervisors/${ref}`, seeds: [1, 2], engine: 'graph', isolate: 'inline', parent,
      publish: () => null, sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect(result.graphStatus, JSON.stringify(result)).toBe('done');
    expect(result.receipt.verdict, JSON.stringify(result.receipt)).toBe('green');
    expect(result.receipt.scenes).toEqual([ref]);
    expect(result.receipt.totals).toMatchObject({ runs: 2, pass: 2, failures: 0 });
    expect(result.receiptPath).not.toBeNull();
    expect(JSON.parse(readFileSync(result.receiptPath!, 'utf8'))).toEqual(result.receipt);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 120_000);

// source: #64958 — reuse the existing proof's seeds and timeout.
test('repair proof exercises production leverage ordering', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'train-repair-64958-'));
  try {
    const result = await runSimKit({
      ref: 'supervisors/GOAL-LAND-REPAIR-64958-PROOF', seeds: [1, 2], engine: 'graph', isolate: 'inline', parent,
      publish: () => null, sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect(result.graphStatus, JSON.stringify(result)).toBe('done');
    expect(result.receipt.verdict, JSON.stringify(result.receipt)).toBe('green');
    expect(result.receipt.scenes).toEqual(['GOAL-LAND-REPAIR-64958-PROOF']);
    expect(result.receipt.totals).toMatchObject({ runs: 2, pass: 2, failures: 0 });
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
  // source: #64958 — same timeout as the existing proof.
}, 120_000);
