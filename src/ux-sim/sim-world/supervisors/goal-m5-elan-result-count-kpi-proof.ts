import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { loadRepairOwnerPolicy, readRepairLedger, repairLedgerPath, repairKpi, type RepairAttemptRow, type RepairRereviewRow, type RepairLedgerRow } from '../../../land-graph/review-reject-owner.js';
import type { SimWorldScenario } from '../types.js';

// Synthetic events enter the same policy-resolved ledger read by `land review-waiver repair-kpi`.
// Process lifecycle cases E2–E7 are n/a: this read-only KPI starts no processes.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-M5-ELAN-RESULT-COUNT-KPI-PROOF',
  title: 'Distinct PRs require a pushed head and its matching PASS receipt',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'm5-result-kpi-'));
    const at = '2026-12-21T12:00:00.000Z';
    const attempt = (pr: number, batch: string, result: RepairAttemptRow['result'] = 'pushed'): RepairAttemptRow => ({
      kind: 'attempt', at, pr, batch, head: 'before', newHead: `${batch}-after`, attempt: 1,
      host: null, wallclockMin: null, result, detail: 'synthetic repair outcome',
    });
    const pass = (a: RepairAttemptRow): RepairRereviewRow => ({ kind: 'rereview', at, pr: a.pr, batch: a.batch, newHead: a.newHead!, verdict: 'PASS' });
    const a = attempt(1, 'a'), retry = attempt(1, 'retry'), b = attempt(2, 'b');
    const failed = attempt(3, 'failed', 'failed'), pending = attempt(4, 'pending');
    const wrongHead = attempt(5, 'wrong-head'), wrongPr = attempt(6, 'wrong-pr');
    const noHead = { ...attempt(7, 'no-head'), newHead: null };
    const unchanged = { ...attempt(8, 'unchanged'), newHead: 'before' };
    const rejected = attempt(9, 'rejected');
    const rows: RepairLedgerRow[] = [a, pass(a), a, pass(a), retry, pass(retry), b, pass(b),
      failed, pass(failed), pending, wrongHead, { ...pass(wrongHead), newHead: 'unrelated' },
      wrongPr, { ...pass(wrongPr), pr: 99 }, noHead, unchanged, pass(unchanged),
      rejected, pass(rejected), { ...pass(rejected), verdict: 'FAIL' }];
    try {
      const file = repairLedgerPath(root, loadRepairOwnerPolicy());
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
      const read = readRepairLedger(file);
      const k = repairKpi(read);
      const empty = repairKpi([]);
      const later = repairKpi(read, '2026-12-21T13:00:00.000Z');
      if (k.repairedPrs !== 2 || !k.line.startsWith('Elan repaired PRs 2 (pushed head with PASS)') ||
        empty.repairedPrs !== 0 || later.repairedPrs !== 0) {
        return { ok: false, reason: 'verified-pr-count', diff: JSON.stringify({ k, empty, later }) };
      }
      ctx.recorder.event('elan-result-count-kpi', { repairedPrs: k.repairedPrs, line: k.line });
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
