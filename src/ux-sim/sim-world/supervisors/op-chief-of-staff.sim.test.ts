// STEWARD-MAIL-CHIEF-OF-STAFF-E4 (0.4.2 P2) — E4 sim-world kernel proof for all 9 OP chief-of-staff
// (COS / STEWARD-MAIL) scenarios across seeds 1–5 × legacy/graph, plus closed-fail verification of the
// same-head signed green receipt + focused exit 0 + unverified evidence-note contract (read failure,
// head mismatch, empty signature / empty focused result).
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { judgeCell, type CellIn, type PrFacts } from '../../../judge-butler/done-when.js';
import { readSimWorldExpectTable } from '../expect-load.js';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios } from './op-chief-of-staff.js';

setDefaultTimeout(240_000);

const SEEDS = [1, 2, 3, 4, 5] as const;

interface SignedReceiptEnvelope {
  readonly head: string;
  readonly status: string;
  readonly signature: string;
  readonly focusedHead: string;
  readonly focusedExit: number | null;
}

function evaluateE4ReceiptPredicate(input: {
  readonly receiptPath: string;
  readonly focusedPath: string;
  readonly unverifiedNote?: string;
}): { readonly verdict: 'PASS' | 'FAIL' | 'INDETERMINATE'; readonly evidenceLine: string } {
  let receipt: Partial<SignedReceiptEnvelope>;
  let focused: { readonly head?: string; readonly exit?: number | null };
  try {
    receipt = JSON.parse(readFileSync(input.receiptPath, 'utf8')) as Partial<SignedReceiptEnvelope>;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { verdict: 'INDETERMINATE', evidenceLine: `판정 미확인 근거(receipt 읽기 실패): ${msg}` };
  }
  try {
    focused = JSON.parse(readFileSync(input.focusedPath, 'utf8')) as { readonly head?: string; readonly exit?: number | null };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { verdict: 'INDETERMINATE', evidenceLine: `판정 미확인 근거(focused 결과 읽기 실패): ${msg}` };
  }
  const receiptHead = typeof receipt.head === 'string' ? receipt.head.trim() : '';
  const focusedHead = typeof focused.head === 'string' ? focused.head.trim() : '';
  const status = typeof receipt.status === 'string' ? receipt.status.trim() : '';
  const signature = typeof receipt.signature === 'string' ? receipt.signature.trim() : '';
  const focusedExit = typeof focused.exit === 'number' ? focused.exit : null;

  if (!receiptHead || !focusedHead || receiptHead !== focusedHead) {
    return { verdict: 'FAIL', evidenceLine: `판정 불가 근거(head 불일치): receipt=${receiptHead || '<empty>'} != focused=${focusedHead || '<empty>'}` };
  }
  if (!signature) {
    return { verdict: 'FAIL', evidenceLine: '판정 불가 근거(빈 서명): RECEIPT_SIGNATURE is empty' };
  }
  if (focusedExit === null) {
    return { verdict: 'FAIL', evidenceLine: '판정 불가 근거(빈 focused 결과): FOCUSED_EXIT is missing' };
  }
  if (status !== 'green' || focusedExit !== 0) {
    return { verdict: 'FAIL', evidenceLine: `판정 불가 근거(상태/종료코드 미달): status=${status || '<empty>'} focusedExit=${focusedExit}` };
  }
  const note = input.unverifiedNote ? ` · 미확인 근거: ${input.unverifiedNote}` : '';
  return { verdict: 'PASS', evidenceLine: `PASS head=${receiptHead} status=${status} sig=present focusedExit=0${note}` };
}

describe('STEWARD-MAIL-CHIEF-OF-STAFF-E4 sim-world proof', () => {
  test('all 9 SUP-CHIEF-* scenes are registered green in sim-world-expect.json and pass via real runSimWorlds kernel (seeds 1–5 × legacy/graph)', async () => {
    const expectedIds = [
      'SUP-CHIEF-55',
      'SUP-CHIEF-JEV-DOWN',
      'SUP-CHIEF-AUTHORITY',
      'SUP-CHIEF-PLAN-LIMIT',
      'SUP-CHIEF-ARRIVAL',
      'SUP-CHIEF-CROWN',
      'SUP-CHIEF-BATCH',
      'SUP-CHIEF-OWNERS',
      'SUP-CHIEF-COS-ALIAS',
    ];
    expect(simWorldScenarios.map(s => s.id)).toEqual(expectedIds);

    const table = readSimWorldExpectTable(join(import.meta.dir, '../../worlds/sim-world-expect.json'));
    for (const id of expectedIds) {
      expect(table.entries[`supervisors/${id}`]?.expect).toBe('green');
    }

    const root = mkdtempSync(join(tmpdir(), 'sim-world-steward-mail-cos-e4-'));
    try {
      for (const id of expectedIds) {
        const observed: string[] = [];
        for (const seed of SEEDS) {
          const runId = `cos-e4-${id.toLowerCase()}-s${seed}`;
          const result = await runSimWorlds({
            worldId: 'supervisors',
            seed,
            engine: 'both',
            only: id,
            stateRoot: root,
            runId,
            expectBaseFile: null,
            isolate: 'inline',
          });
          expect(result.ok).toBe(true);
          expect(existsSync(result.summaryPath)).toBe(true);
          const persisted = JSON.parse(readFileSync(result.summaryPath, 'utf8')) as {
            runId: string;
            ok: boolean;
            scenarios: Array<{ scenario: string; engine: string; expected: string | null; actual: string; verdict: string; dir: string }>;
          };
          expect(persisted.runId).toBe(runId);
          expect(persisted.ok).toBe(true);
          expect(persisted.scenarios.map(r => [r.scenario, r.engine, r.expected, r.actual, r.verdict])).toEqual([
            [id, 'legacy', 'green', 'pass', 'pass'],
            [id, 'graph', 'green', 'pass', 'pass'],
          ]);
          for (const row of persisted.scenarios) {
            expect(existsSync(join(row.dir, 'verdict.json'))).toBe(true);
            expect(existsSync(join(row.dir, 'events.jsonl'))).toBe(true);
            observed.push(`${row.engine}/${seed}:${row.verdict}`);
          }
        }
        expect(observed).toEqual([
          'legacy/1:pass', 'graph/1:pass',
          'legacy/2:pass', 'graph/2:pass',
          'legacy/3:pass', 'graph/3:pass',
          'legacy/4:pass', 'graph/4:pass',
          'legacy/5:pass', 'graph/5:pass',
        ]);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('same-head signed green receipt + focused exit 0 passes; read failure, head mismatch, and empty signature/result fail closed with evidence lines', () => {
    const root = mkdtempSync(join(tmpdir(), 'steward-mail-cos-e4-verdict-'));
    try {
      const head = '28afb3e97d62c27897b03e761c8c8c1139afc9d7';
      const otherHead = '0000000000000000000000000000000000000000';
      const e4Line = 'E4 test 층 — runId cos-e4-sim-1 · event: checklist.evidence.run · 2026-12-01T00:00:00Z · host sim-host-a · 칸 STEWARD-MAIL-CHIEF-OF-STAFF-E4 · 명령: bun test src/ux-sim/sim-world/supervisors/op-chief-of-staff.sim.test.ts · rc 0 (evidence run · synthetic/test)';
      const cell: CellIn = {
        id: 'STEWARD-MAIL-CHIEF-OF-STAFF-E4',
        title: 'STEWARD-MAIL-CHIEF-OF-STAFF — E4 sim/test-universe evidence',
        status: 'yellow',
        owner: 'OP',
        evidence: `#40925 merged\n${e4Line}`,
        updatedAt: '2026-12-01T00:00:00.000Z',
        updatedBy: 'HAND-SIM',
        doneCriterion: 'Same-head signed green receipt + focused exit 0 with unverified evidence lines',
      };
      const binding = { declared: ['STEWARD-MAIL-CHIEF-OF-STAFF-E4'], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] };

      // 1. Happy path: same-head signed green receipt + focused exit 0 + unverified note
      const goodReceipt = join(root, 'good-receipt.json');
      const goodFocused = join(root, 'good-focused.json');
      writeFileSync(goodReceipt, JSON.stringify({ head, status: 'green', signature: 'sig-ed25519-sim-ok', dir: `PREGATE-GREEN/40925-${head.slice(0, 12)}-sim-host-a`, focusedFiles: 1, focused: { pass: 9, fail: 0 } }), 'utf8');
      writeFileSync(goodFocused, JSON.stringify({ head, exit: 0 }), 'utf8');
      const predOk = evaluateE4ReceiptPredicate({ receiptPath: goodReceipt, focusedPath: goodFocused, unverifiedNote: '미재현 추론 없음' });
      expect(predOk.verdict).toBe('PASS');
      expect(predOk.evidenceLine).toContain('status=green');
      expect(predOk.evidenceLine).toContain('focusedExit=0');
      expect(predOk.evidenceLine).toContain('미확인 근거:');

      const okFacts = new Map<number, PrFacts>([[40925, {
        pr: 40925, merged: true, landedHead: head,
        receipt: { head, dir: `PREGATE-GREEN/40925-${head.slice(0, 12)}-sim-host-a`, focusedFiles: 1, focused: { pass: 9, fail: 0 } },
        files: ['src/ux-sim/sim-world/supervisors/op-chief-of-staff.sim.test.ts'], securityFindings: [], binding,
      }]]);
      expect(judgeCell(cell, okFacts).kind).toBe('sign');

      // 2. Failure path ①: receipt or focused execution result read failure injected -> INDETERMINATE + judgeCell missing
      const corruptReceipt = join(root, 'corrupt-receipt.json');
      writeFileSync(corruptReceipt, '{corrupt json', 'utf8');
      const predReadReceiptFail = evaluateE4ReceiptPredicate({ receiptPath: corruptReceipt, focusedPath: goodFocused });
      expect(predReadReceiptFail.verdict).toBe('INDETERMINATE');
      expect(predReadReceiptFail.evidenceLine).toContain('판정 미확인 근거(receipt 읽기 실패)');

      const predReadFocusedFail = evaluateE4ReceiptPredicate({ receiptPath: goodReceipt, focusedPath: join(root, 'missing-focused.json') });
      expect(predReadFocusedFail.verdict).toBe('INDETERMINATE');
      expect(predReadFocusedFail.evidenceLine).toContain('판정 미확인 근거(focused 결과 읽기 실패)');

      const missingReceiptFacts = new Map<number, PrFacts>([[40925, {
        pr: 40925, merged: true, landedHead: head, receipt: null,
        files: ['src/ux-sim/sim-world/supervisors/op-chief-of-staff.sim.test.ts'], securityFindings: [], binding,
      }]]);
      expect(judgeCell(cell, missingReceiptFacts).kind).toBe('missing');

      // 3. Failure path ②: mismatched head between receipt and focused result -> FAIL + judgeCell missing
      const mismatchFocused = join(root, 'mismatch-focused.json');
      writeFileSync(mismatchFocused, JSON.stringify({ head: otherHead, exit: 0 }), 'utf8');
      const predMismatch = evaluateE4ReceiptPredicate({ receiptPath: goodReceipt, focusedPath: mismatchFocused });
      expect(predMismatch.verdict).toBe('FAIL');
      expect(predMismatch.evidenceLine).toContain('판정 불가 근거(head 불일치)');

      const mismatchFacts = new Map<number, PrFacts>([[40925, {
        pr: 40925, merged: true, landedHead: head,
        receipt: { head: otherHead, dir: `PREGATE-GREEN/40925-${otherHead.slice(0, 12)}-sim-host-a`, focusedFiles: 1, focused: { pass: 9, fail: 0 } },
        files: ['src/ux-sim/sim-world/supervisors/op-chief-of-staff.sim.test.ts'], securityFindings: [], binding,
      }]]);
      const mismatchVerdict = judgeCell(cell, mismatchFacts);
      expect(mismatchVerdict.kind).toBe('missing');
      expect(mismatchVerdict.why).toContain('≠ landed');

      // 4. Failure path ③: empty signature or empty/failed focused result -> FAIL + judgeCell missing
      const emptySigReceipt = join(root, 'empty-sig-receipt.json');
      writeFileSync(emptySigReceipt, JSON.stringify({ head, status: 'green', signature: '' }), 'utf8');
      const predEmptySig = evaluateE4ReceiptPredicate({ receiptPath: emptySigReceipt, focusedPath: goodFocused });
      expect(predEmptySig.verdict).toBe('FAIL');
      expect(predEmptySig.evidenceLine).toContain('판정 불가 근거(빈 서명)');

      const emptyResultFocused = join(root, 'empty-focused.json');
      writeFileSync(emptyResultFocused, JSON.stringify({ head, exit: null }), 'utf8');
      const predEmptyResult = evaluateE4ReceiptPredicate({ receiptPath: goodReceipt, focusedPath: emptyResultFocused });
      expect(predEmptyResult.verdict).toBe('FAIL');
      expect(predEmptyResult.evidenceLine).toContain('판정 불가 근거(빈 focused 결과)');

      const unreadableFocusedFacts = new Map<number, PrFacts>([[40925, {
        pr: 40925, merged: true, landedHead: head,
        receipt: { head, dir: `PREGATE-GREEN/40925-${head.slice(0, 12)}-sim-host-a`, focusedFiles: 1, focused: null },
        files: ['src/ux-sim/sim-world/supervisors/op-chief-of-staff.sim.test.ts'], securityFindings: [], binding,
      }]]);
      expect(judgeCell(cell, unreadableFocusedFacts).kind).toBe('missing');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
