import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const WORLDS = resolve(import.meta.dir, '../../worlds');
const PACK_YAML = join(WORLDS, 'packs', 'ops', 'pulse-red-receipt-repair.yaml');
const EXPECT_JSON = join(WORLDS, 'expect', 'ops', 'pulse-red-receipt-repair.json');

test('PULSE-RED-RECEIPT-REPAIR: current-head RED receipts classify as repair and stay out of pregate-wait', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'pulse-red-receipt-repair-'));
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'ops',
      seed: 1,
      engine: 'graph',
      only: 'PULSE-RED-RECEIPT-REPAIR',
      runDir,
      packRoot: WORLDS,
      expectFile: EXPECT_JSON,
      expectBaseFile: null,
    });
    expect(rows).toEqual([expect.objectContaining({ verdict: 'pass', scenario: 'PULSE-RED-RECEIPT-REPAIR' })]);
    const events = readFileSync(join(rows[0]!.dir, 'events.jsonl'), 'utf8')
      .trim().split('\n').map(line => JSON.parse(line) as { kind: string; data: Record<string, unknown> });
    const ev = events.find(e => e.kind === 'pulse.red_receipt_repair')?.data;
    expect(ev).toEqual({
      cell: 'PULSE-PREGATE-WAIT-RED-RECEIPT-2',
      redRepairPrs: [101, 102, 103],
      routedPrs: [201, 202, 204],
      binding: 'pregate-wait',
      onlyRedBinding: 'on-target',
      rerunRedRepairPrs: [102, 103],
    });
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 30_000);

test('PULSE-RED-RECEIPT-REPAIR is registered green in ops pack & expect', () => {
  expect(readFileSync(PACK_YAML, 'utf8')).toContain('PULSE-RED-RECEIPT-REPAIR');
  const exp = JSON.parse(readFileSync(EXPECT_JSON, 'utf8')) as { entries: Record<string, { expect: string }> };
  expect(exp.entries['ops/PULSE-RED-RECEIPT-REPAIR']?.expect).toBe('green');
});
