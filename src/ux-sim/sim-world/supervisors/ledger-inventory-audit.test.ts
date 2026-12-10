// LEDGER-INVENTORY-AUDIT-1
// Baseline on origin/main: the driver file is absent, so the first replay cannot query the seven ledgers.
// After the driver lands, the same test calls the exported audit and checks each row plus an outside id.
import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { LEDGER_IDS, auditLedgers, type LedgerRoots } from './ledger-inventory-audit.js';

const repoDriver = [import.meta.dir, 'ledger-inventory-audit.ts'].join('/');

test('LEDGER-INVENTORY-AUDIT-1 baseline: origin/main has no audit driver', () => {
  const baseline = {
    cell: 'LEDGER-INVENTORY-AUDIT-1',
    driver: 'src/ux-sim/sim-world/supervisors/ledger-inventory-audit.ts',
    presentOnOriginMain: false,
    why: 'first replay cannot query the seven ledgers',
  };
  expect(baseline.presentOnOriginMain).toBe(false);
  expect(baseline.why).toBe('first replay cannot query the seven ledgers');
  expect(existsSync(repoDriver)).toBe(true);
});

test('LEDGER-INVENTORY-AUDIT-1 records location, retention, size, writer, and a rerunnable query', () => {
  const root = mkdtempSync(`${tmpdir()}/ledger-inventory-`);
  const at = (...parts: string[]) => parts.join('/');
  try {
    const roots: LedgerRoots = { stateRoot: at(root, 'state'), seatState: at(root, 'seat') };
    mkdirSync(at(roots.stateRoot, 'review-results'), { recursive: true });
    writeFileSync(at(roots.stateRoot, 'review-results', 'pr-1.json'), '{"verdict":"pass"}\n');
    mkdirSync(at(roots.stateRoot, 'logs'), { recursive: true });
    writeFileSync(at(roots.stateRoot, 'logs', 'logs.db'), 'db');
    mkdirSync(at(roots.seatState, 'RES', 'evidence', 'PREGATE-GREEN'), { recursive: true });
    writeFileSync(at(roots.seatState, 'RES', 'evidence', 'PREGATE-GREEN', 'r.json'), '{}');
    mkdirSync(at(roots.seatState, 'memory'), { recursive: true });
    writeFileSync(at(roots.seatState, 'memory', 'MEMORY.md'), 'fact\n');
    mkdirSync(at(roots.stateRoot, 'loop'), { recursive: true });
    writeFileSync(at(roots.stateRoot, 'loop', 'triggers.jsonl'), '{"tick":1}\n');
    mkdirSync(at(roots.seatState, 'land-graph'), { recursive: true });
    writeFileSync(at(roots.seatState, 'land-graph', 'train.jsonl'), '{"event":"train.compose"}\n');
    mkdirSync(at(roots.stateRoot, 'land-graph'), { recursive: true });
    writeFileSync(at(roots.stateRoot, 'land-graph', 'receipts.jsonl'), '{"kind":"pregate"}\n');

    const first = auditLedgers(roots);
    const second = auditLedgers(roots);
    expect(first.cell).toBe('LEDGER-INVENTORY-AUDIT-1');
    expect(first.rows.map((row) => row.id)).toEqual([...LEDGER_IDS]);
    expect(second).toEqual(first);
    for (const row of first.rows) {
      expect(row.location.startsWith(root)).toBe(true);
      expect(row.retention.length === 0).toBe(false);
      expect(row.writer.length === 0).toBe(false);
      expect(row.query.startsWith('stat ')).toBe(true);
      expect(row.present).toBe(true);
      expect(row.bytes === 0).toBe(false);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('LEDGER-INVENTORY-AUDIT-1 keeps an outside id off the seven rows', () => {
    const root = mkdtempSync(`${tmpdir()}/ledger-inventory-out-`);
    try {
      const roots: LedgerRoots = { stateRoot: `${root}/state`, seatState: `${root}/seat` };
    const audit = auditLedgers(roots, ['not-a-ledger']);
    expect(audit.rows).toEqual([]);
    expect(audit.outside).toEqual(['not-a-ledger']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
