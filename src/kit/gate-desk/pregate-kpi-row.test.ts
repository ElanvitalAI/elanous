// PREGATE-DESK-KPI-CORE-PROOF — the desk's pregate KPI row · expectations are independent literals.
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseJobKinds, pregateKpiPrimary, pregateKpiRow } from './index.js';
import { readPregateKpiReceipts } from './live.js';

const NOW = Date.parse('2026-12-17T00:00:00Z');
const minutes = (n: number): number => n * 60_000; // not-policy: unit conversion
const r = (ageMin: number, receipt: unknown) => ({ atMs: NOW - minutes(ageMin), receipt });
const ratchet = (exit: number) => ({ name: 'ratchet', exit });

test('counts core-proof RED · unmeasured · ratchet RED per window', () => {
  const row = pregateKpiRow([
    r(10, { coreProof: { status: 'green' }, steps: [ratchet(0)] }),
    r(20, { coreProof: { status: 'red' }, failure: 'ratchet', steps: [ratchet(1)] }),
    r(30, { coreProof: { status: 'red' }, steps: [{ name: 'rules-and-ratchets', exit: 0 }] }),
    r(40, { steps: [ratchet(0)] }),
    r(300, { coreProof: { status: 'weird' }, steps: [ratchet(2)] }),
  ], [60, 1440], NOW);
  expect(row.tree).toBe('OP-KPI-TREE-HONEST');
  expect(row.accountable).toBe('GATE-DESK');
  expect(row.windows).toEqual([
    { windowMin: 60, receipts: 4, coreProofRed: 2, coreProofUnmeasured: 1, ratchetRed: 1 },
    { windowMin: 1440, receipts: 5, coreProofRed: 2, coreProofUnmeasured: 2, ratchetRed: 2 },
  ]);
  expect(pregateKpiPrimary(row)).toEqual({ pregateCoreProofRed: 2, pregateCoreProofUnmeasured: 1, pregateRatchetRed: 1 });
});

test('a count that cannot be measured is null, never 0', () => {
  expect(pregateKpiRow(null, [60], NOW).windows).toEqual([{ windowMin: 60, receipts: null, coreProofRed: null, coreProofUnmeasured: null, ratchetRed: null }]);
  expect(pregateKpiRow([], [60], NOW).windows).toEqual([{ windowMin: 60, receipts: 0, coreProofRed: null, coreProofUnmeasured: null, ratchetRed: null }]);
  expect(pregateKpiRow([r(90, { steps: [ratchet(1)] })], [60], NOW).windows[0]!.coreProofRed).toBeNull();
  // receipts with no ratchet step · an unparsed receipt: core proof is measured (0 red · 2 unmeasured), the ratchet count is null
  expect(pregateKpiRow([r(5, { steps: [{ name: 'diff-check', exit: 0 }] }), r(6, null)], [60], NOW).windows[0]).toEqual(
    { windowMin: 60, receipts: 2, coreProofRed: 0, coreProofUnmeasured: 2, ratchetRed: null });
  expect(pregateKpiPrimary(pregateKpiRow(null, [], NOW))).toEqual({ pregateCoreProofRed: null, pregateCoreProofUnmeasured: null, pregateRatchetRed: null });
});

test('the store reader: both lanes by mtime · a missing store holds nothing · an unlistable lane is null', () => {
  const seat = mkdtempSync(join(tmpdir(), 'pregate-kpi-'));
  const put = (lane: string, name: string, ageMin: number, body: string) => {
    const dir = join(seat, 'RES', 'evidence', lane, name);
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'receipt.json');
    writeFileSync(file, body);
    utimesSync(file, new Date(NOW - minutes(ageMin)), new Date(NOW - minutes(ageMin)));
  };
  expect(readPregateKpiReceipts(seat, NOW, minutes(60))).toEqual([]);
  put('PREGATE-GREEN', '1-aaaaaaaaaaaa-h', 10, '{"coreProof":{"status":"green"}}');
  put('PREGATE-RED', '2-bbbbbbbbbbbb-h', 20, 'not json');
  put('PREGATE-RED', '3-cccccccccccc-h', 600, '{}');
  const read = readPregateKpiReceipts(seat, NOW, minutes(60))!;
  expect(read.map((x) => x.receipt)).toEqual([{ coreProof: { status: 'green' } }, null]);
  const broken = mkdtempSync(join(tmpdir(), 'pregate-kpi-'));
  mkdirSync(join(broken, 'RES', 'evidence'), { recursive: true });
  writeFileSync(join(broken, 'RES', 'evidence', 'PREGATE-GREEN'), 'a file, not a lane dir');
  expect(readPregateKpiReceipts(broken, NOW, minutes(60))).toBeNull();
});

test('job-kinds.yaml desk.pregate_kpi_windows_min parses · absent = none · a bad list is refused', () => {
  const base = (desk: string) => `version: 1\nkinds: {}\ndesk:\n  overrun_multiplier: 1.5\n  lost_grace_min: 2\n  keep_done_min: 1440\n  submit_per_tick_max: 40\n${desk}`;
  expect(parseJobKinds(base('  pregate_kpi_windows_min: [30, 720]\n')).desk.pregateKpiWindowsMin).toEqual([30, 720]);
  expect(parseJobKinds(base('')).desk.pregateKpiWindowsMin).toBeUndefined();
  expect(() => parseJobKinds(base('  pregate_kpi_windows_min: []\n'))).toThrow('pregate_kpi_windows_min');
});
