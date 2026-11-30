// GREEN-TRIAGE-READY-SEMANTICS — isolated synthetic tests covering all five readiness states
// (path-only, head-mismatch, independent FAIL/PARTIAL, verified PASS, preexisting-only baseline exception)
// plus the three required failure paths (read-error, raw output missing, empty receipt) and controller output.
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChecklistItem } from './checklist.js';
import {
  assessGreenTriageReadiness,
  createDiskReceiptProbe,
  isVerifiedSignable,
  parseMergeLog,
  parseReceiptProbeFromFile,
  renderGreenTriage,
  triageGreen,
  type GreenTriageReceiptProbe,
} from './green-triage.js';
import { decideThroughput, type ThroughputSnapshot } from '../loops/throughput-controller.js';

const HEAD_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const HEAD_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const HEAD_C = 'cccccccccccccccccccccccccccccccccccccccc';
const HEAD_D = 'dddddddddddddddddddddddddddddddddddddddd';
const HEAD_E = 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';
const HEAD_F = 'ffffffffffffffffffffffffffffffffffffffff';
const HEAD_G = '1111111111111111111111111111111111111111';
const HEAD_H = '2222222222222222222222222222222222222222';
const HEAD_I = '3333333333333333333333333333333333333333';
const WRONG_HEAD = '9999999999999999999999999999999999999999';

const MERGE_LOG = [
  `${HEAD_A}\tfeat: valid pass (#40701)`,
  `${HEAD_B}\tfeat: preexisting baseline (#40702)`,
  `${HEAD_C}\tfeat: path only (#40703)`,
  `${HEAD_D}\tfeat: head mismatch (#40704)`,
  `${HEAD_E}\tfeat: turn gives up (#40736)`,
  `${HEAD_F}\tfeat: seat assign (#40706)`,
  `${HEAD_G}\tfeat: yaml seat roles (#40707)`,
  `${HEAD_H}\tfeat: valid pass 2 (#40708)`,
  `${HEAD_I}\tfeat: empty receipt (#40709)`,
].join('\n');

function cell(id: string, evidence: string): ChecklistItem {
  return { id, title: id, status: 'yellow', evidence, owner: 'OP', updatedAt: '2026-11-30T00:00:00Z', updatedBy: 'OP' };
}

function baseSnapshot(judgeReady: ThroughputSnapshot['judgeReady']): ThroughputSnapshot {
  return {
    now: '2026-11-30T16:00:00.000Z',
    version: '0.4.1',
    targets: { landsPerH: 10, greensPerH: 10 },
    landsLastHour: 10,
    graphLandsLastHour: 10,
    greensLastHour: 0,
    judgeReady,
    landsWithoutCell: 0,
    land: { readyToLand: 0, slots: 2, mode: 'live', lastTickAgeMin: 5, avgTickMin: 4 },
    churn: [],
    openPrs: [],
    awaitingPregate: [],
    receipts: [],
    pregateHosts: ['lanehost', 'lanehost2'],
    hands: { free: ['HAND-01'], holdingIdle: [], working: 2 },
    frozen: [],
    readyCells: 6,
  };
}

test('distinguishes all five readiness states and preserves approved preexisting-only baseline exception', () => {
  const items: ChecklistItem[] = [
    cell('VALID-PASS-1', `#40701 merged · PREGATE-GREEN/40701-${HEAD_A.slice(0, 12)}-lanehost/receipt.json`),
    cell('VALID-PASS-2', `#40708 merged · PREGATE-GREEN/40708-${HEAD_H.slice(0, 12)}-lanehost/receipt.json`),
    cell('PREEXISTING-OK', `#40702 merged · PREGATE-GREEN/40702-${HEAD_B.slice(0, 12)}-lanehost/receipt.json`),
    cell('PATH-ONLY', `#40703 merged · PREGATE-GREEN/40703-${HEAD_C.slice(0, 12)}-lanehost/receipt.json`),
    cell('HEAD-MISMATCH', `#40704 merged · PREGATE-GREEN/40704-${HEAD_D.slice(0, 12)}-lanehost/receipt.json`),
    cell('TURN-GIVES-UP-NO-WORK-40736', `#40736 merged · PREGATE-GREEN/40736-${HEAD_E.slice(0, 12)}-lanehost/receipt.json · JUD focused exit1/security fail · 원출력 결손`),
    cell('SEAT-ASSIGN', `#40706 merged · PREGATE-GREEN/40706-${HEAD_F.slice(0, 12)}-lanehost/receipt.json · 기존 보안 FAIL`),
    cell('YAML-SEAT-ROLES', `#40707 merged · PREGATE-GREEN/40707-${HEAD_G.slice(0, 12)}-lanehost/receipt.json · B2 미증명`),
  ];

  const probes: Record<number, GreenTriageReceiptProbe> = {
    // Valid PASS with REVIEW_REQUIRED preserved (adds no new security/full gate).
    40701: { state: 'parsed', expectedHead: HEAD_A, receiptHead: HEAD_A, focusedCount: 2, focusedExit: 0, securityStatus: 'REVIEW_REQUIRED' },
    40708: { state: 'parsed', expectedHead: HEAD_H, receiptHead: HEAD_H, grade: 'L0', focusedCount: 0, focusedExit: null },
    // Approved preexisting-only baseline exception preserved.
    40702: { state: 'parsed', expectedHead: HEAD_B, receiptHead: HEAD_B, focusedCount: 3, focusedExit: 1, focusedBaseline: { mine: 2, newFailures: [] } },
    40703: { state: 'path-only', expectedHead: HEAD_C },
    40704: { state: 'parsed', expectedHead: HEAD_D, receiptHead: WRONG_HEAD, focusedCount: 1, focusedExit: 0 },
    40736: { state: 'parsed', expectedHead: HEAD_E, receiptHead: HEAD_E, focusedCount: 1, focusedExit: 1, rawOutputMissing: true, priorVerdict: 'fail' },
    40706: { state: 'parsed', expectedHead: HEAD_F, receiptHead: HEAD_F, focusedCount: 1, focusedExit: 0, securityStatus: 'FAIL' },
    40707: { state: 'parsed', expectedHead: HEAD_G, receiptHead: HEAD_G, focusedCount: 1, focusedExit: 0, priorVerdict: 'partial' },
  };

  const result = triageGreen('0.4.1', items, {
    merged: parseMergeLog(MERGE_LOG),
    greenLanes: [],
    receiptProbe: (pr) => probes[pr] ?? null,
  });

  expect(result.counts.judge).toBe(8);
  expect(result.readinessCounts).toEqual({
    candidates: 8,
    verifiedSignable: 3,
    verifiedPass: 2,
    preexistingOnly: 1,
    unverified: 1,
    headMismatch: 1,
    independentFail: 3,
  });
  expect(result.rows.judge.map((r) => [r.id, r.readiness])).toEqual([
    ['VALID-PASS-1', 'verified-pass'],
    ['VALID-PASS-2', 'verified-pass'],
    ['PREEXISTING-OK', 'preexisting-only'],
    ['PATH-ONLY', 'unverified'],
    ['HEAD-MISMATCH', 'head-mismatch'],
    ['TURN-GIVES-UP-NO-WORK-40736', 'independent-fail'],
    ['SEAT-ASSIGN', 'independent-fail'],
    ['YAML-SEAT-ROLES', 'independent-fail'],
  ]);
  expect(isVerifiedSignable('verified-pass')).toBe(true);
  expect(isVerifiedSignable('preexisting-only')).toBe(true);
  expect(isVerifiedSignable('unverified')).toBe(false);
  expect(isVerifiedSignable('head-mismatch')).toBe(false);
  expect(isVerifiedSignable('independent-fail')).toBe(false);

  const rendered = renderGreenTriage(result);
  expect(rendered).toContain('verified-signable 3 · unverified 1 · blocked 4');
  expect(rendered).toContain('(a) judge candidates — merged + receipt path: 8');

  // Controller output includes ONLY verified-signable cells and excludes path-only / head-mismatch / independent-fail.
  const verdict = decideThroughput(baseSnapshot(result.rows.judge.map((r) => ({
    cell: r.id,
    prs: r.mergedPrs,
    readiness: r.readiness,
    readinessDetail: r.readinessDetail,
  }))));
  expect(verdict.binding.kind).toBe('green-judge');
  expect(verdict.judgeReadiness).toEqual(result.readinessCounts);
  expect(verdict.unmeasured).toContain('judge-unverified(1)');
  expect(verdict.binding.signal).toContain('candidates 8 · verified-signable 3 (preexisting-only 1) · unverified 1 · blocked 4');
  const cardBody = verdict.lever.actions[0]!.body;
  expect(cardBody).toContain('VALID-PASS-1(#40701)');
  expect(cardBody).toContain('VALID-PASS-2(#40708)');
  expect(cardBody).toContain('PREEXISTING-OK(#40702)');
  expect(cardBody).not.toContain('PATH-ONLY');
  expect(cardBody).not.toContain('HEAD-MISMATCH');
  expect(cardBody).not.toContain('TURN-GIVES-UP-NO-WORK-40736');
  expect(cardBody).not.toContain('SEAT-ASSIGN');
  expect(cardBody).not.toContain('YAML-SEAT-ROLES');
});

test('failure paths: read-error → unverified, rawOutputMissing → independent-fail, empty receipt → unverified; path-only never triggers batch sign', () => {
  const root = mkdtempSync(join(tmpdir(), 'green-triage-ready-'));
  try {
    const laneEmpty = `40709-${HEAD_I.slice(0, 12)}-lanehost`;
    mkdirSync(join(root, laneEmpty), { recursive: true });
    writeFileSync(join(root, laneEmpty, 'receipt.json'), '{}\n');

    const laneMalformed = `40703-${HEAD_C.slice(0, 12)}-lanehost`;
    mkdirSync(join(root, laneMalformed), { recursive: true });
    writeFileSync(join(root, laneMalformed, 'receipt.json'), '{not-valid-json');

    const laneRawMissing = `40736-${HEAD_E.slice(0, 12)}-lanehost`;
    mkdirSync(join(root, laneRawMissing), { recursive: true });
    writeFileSync(join(root, laneRawMissing, 'receipt.json'), JSON.stringify({
      head: HEAD_E,
      focused: ['src/x.test.ts'],
      steps: [{ name: 'focused', exit: 0, rawMissing: true }],
    }));

    const laneDirectoryAsFile = join(root, 'unreadable-dir');
    mkdirSync(laneDirectoryAsFile, { recursive: true });
    expect(parseReceiptProbeFromFile(laneDirectoryAsFile).state).toBe('read-error');
    expect(assessGreenTriageReadiness({ evidence: '#40703 merged', receiptPath: laneDirectoryAsFile, probe: parseReceiptProbeFromFile(laneDirectoryAsFile) }).readiness).toBe('unverified');

    const probe = createDiskReceiptProbe(root, (pr) => ({ 40709: HEAD_I, 40703: HEAD_C, 40736: HEAD_E }[pr] ?? null));
    const items = [
      cell('EMPTY-RECEIPT', `#40709 merged · PREGATE-GREEN/${laneEmpty}`),
      cell('READ-ERROR-RECEIPT', `#40703 merged · PREGATE-GREEN/${laneMalformed}`),
      cell('RAW-MISSING-RECEIPT', `#40736 merged · PREGATE-GREEN/${laneRawMissing}`),
      cell('PATH-ONLY-NO-FILE', `#40701 merged · PREGATE-GREEN/40701-${HEAD_A.slice(0, 12)}-lanehost`),
    ];
    const result = triageGreen('0.4.1', items, {
      merged: parseMergeLog(MERGE_LOG),
      greenLanes: [],
      receiptProbe: probe,
    });
    expect(result.rows.judge.map((r) => [r.id, r.readiness])).toEqual([
      ['EMPTY-RECEIPT', 'unverified'],
      ['READ-ERROR-RECEIPT', 'unverified'],
      ['RAW-MISSING-RECEIPT', 'independent-fail'],
      ['PATH-ONLY-NO-FILE', 'unverified'],
    ]);
    expect(result.readinessCounts).toEqual({
      candidates: 4,
      verifiedSignable: 0,
      verifiedPass: 0,
      preexistingOnly: 0,
      unverified: 3,
      headMismatch: 0,
      independentFail: 1,
    });

    // Controller MUST NOT fire green-judge batch sign when verifiedSignable === 0.
    const verdict = decideThroughput(baseSnapshot(result.rows.judge.map((r) => ({
      cell: r.id,
      prs: r.mergedPrs,
      readiness: r.readiness,
      readinessDetail: r.readinessDetail,
    }))));
    expect(verdict.binding.kind).not.toBe('green-judge');
    expect(verdict.lever.actions).toEqual([]);
    expect(verdict.judgeReadiness?.verifiedSignable).toBe(0);
    expect(verdict.judgeReadiness?.unverified).toBe(3);
    expect(verdict.unmeasured).toContain('judge-unverified(3)');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
