// GREEN-TRIAGE-READY-SEMANTICS — the LIVE door (`eln release checklist green-triage` reads `readLiveGreenTriageSources`):
// regression of OP 12-01 03:4x — the CLI read sources WITHOUT the receipt probe, so NOT_SIGNED cells (focused exit 1 · JUD
// FAIL/PARTIAL) were printed as «(a) judge now». Real lane directories on disk (isolated tmp · ELANOUS_PREGATE_GREEN_DIR shape);
// git log / binding / butler tick injected. Expectations are literals.
import '../domains/release-tool.js';
import { afterAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChecklistItem } from './checklist.js';
import { readLiveGreenTriageSources, renderGreenTriage, triageGreen } from './green-triage.js';
import { decideThroughput, type ThroughputSnapshot } from '../loops/throughput-controller.js';

const ROOT = mkdtempSync(join(tmpdir(), 'green-door-'));
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));
const sha = (c: string): string => c.repeat(40);
const lane = (pr: number, head: string, receipt: string | object | null): string => {
  const name = `${pr}-${head.slice(0, 12)}-simhost`;
  mkdirSync(join(ROOT, name), { recursive: true });
  if (receipt !== null) writeFileSync(join(ROOT, name, 'receipt.json'), typeof receipt === 'string' ? receipt : JSON.stringify(receipt));
  return name;
};
const pass = (head: string, extra: object = {}): object => ({ head, grade: 'L2', focused: ['a.test.ts'], focusedExit: 0, security: 'REVIEW_REQUIRED', ...extra });

// the same implementation HEAD per PR · 5 states + 3 failure paths + keyed/unkeyed JUD FAIL/PARTIAL under JUDGE-STANDARD-ONE-YAML
const H = {
  pass: sha('a'), pre: sha('b'), path: sha('c'), mis: sha('d'), jud: sha('e'), sec: sha('f'),
  b2: sha('1'), raw: sha('2'), bad: sha('3'), empty: sha('4'), exit1: sha('5'),
  partial: sha('6'), unkeyed: sha('7'),
};
lane(41001, H.pass, pass(H.pass));                                 // valid PASS (REVIEW_REQUIRED preserved — no new security gate)
lane(41002, H.pre, { head: H.pre, focused: ['a.test.ts'], focusedExit: 1, focusedBaseline: { mine: 2, newFailures: [] } });
lane(41003, H.path, null);                                         // path only — no receipt.json
lane(41004, H.mis, pass(sha('9')));                                // receipt payload names another head than its lane
lane(41005, H.jud, pass(H.jud));                                   // keyed JUD FAIL in cell evidence
lane(41006, H.sec, pass(H.sec));                                   // keyed security-4 FAIL in cell evidence
lane(41007, H.b2, pass(H.b2));                                     // keyed JUD PARTIAL in cell evidence
lane(41008, H.raw, pass(H.raw, { rawOutputMissing: true }));       // rawOutputMissing (FU under JUDGE-STANDARD-ONE-YAML · fail in strict)
lane(41009, H.bad, '{not json');                                   // receipt read failure
lane(41010, H.empty, '');                                          // empty receipt
lane(41011, H.exit1, pass(H.exit1, { focusedExit: 1 }));           // focused exit 1, no baseline exception
lane(41012, H.partial, pass(H.partial, { priorVerdict: 'partial' })); // structured receipt PARTIAL verdict
lane(41013, H.unkeyed, pass(H.unkeyed));                           // unkeyed JUD FAIL (dispute under JUDGE-STANDARD-ONE-YAML)

const merge = (pr: number, c: string): string => `${sha(c)}\tfeat: x (#${pr})`;
const LOG = [
  merge(41001, '6'), merge(41002, '7'), merge(41003, '8'), merge(41004, '9'), merge(41005, 'a'),
  merge(41006, 'b'), merge(41007, 'c'), merge(41008, 'd'), merge(41009, 'e'), merge(41010, 'f'),
  merge(41011, '0'), merge(41012, '1'), merge(41013, '2'),
].join('\n');
const cell = (id: string, pr: number, more = ''): ChecklistItem => ({ id, title: id, status: 'yellow', evidence: `#${pr} merged${more}`, owner: 'OP', updatedAt: '2026-12-01T00:00:00Z', updatedBy: 'OP' });
const CELLS = [
  cell('PASS', 41001),
  cell('PRE', 41002),
  cell('PATH', 41003),
  cell('MIS', 41004),
  cell('JUD', 41005, ' · JUD 판정: FAIL (기준 미충족)\n근거키: criterion-contradicted'),
  cell('SEAT-ASSIGN', 41006, ' · 보안 FAIL\n근거키: security-4-real-defect'),
  cell('YAML-SEAT-ROLES', 41007, ' · JUD PARTIAL · B2 미증명\n근거키: criterion-contradicted'),
  cell('RAW', 41008),
  cell('BAD', 41009),
  cell('EMPTY', 41010),
  cell('EXIT1', 41011),
  cell('PARTIAL-RECEIPT', 41012),
  cell('UNKEYED-JUD', 41013, ' · JUD 판정: FAIL (형식·원출력 결손)'),
];

function snapshotFor(judgeReady: ThroughputSnapshot['judgeReady']): ThroughputSnapshot {
  return {
    now: '2026-12-01T08:00:00.000Z', version: '0.4.2', targets: { landsPerH: 10, greensPerH: 10 },
    landsLastHour: 10, graphLandsLastHour: 10, greensLastHour: 0, judgeReady, landsWithoutCell: 0,
    land: { readyToLand: 0, slots: 2, mode: 'live', lastTickAgeMin: 5, avgTickMin: 4 },
    churn: [], openPrs: [], awaitingPregate: [], receipts: [], pregateHosts: ['simhost'],
    hands: { free: ['HAND-14'], holdingIdle: [], working: 1 }, frozen: [], readyCells: 2,
  };
}

test('the live door classifies every judge candidate — separates verified signable from unverified/blocked under live policy', () => {
  const sources = readLiveGreenTriageSources({ dir: ROOT, gitLog: () => LOG, binding: () => undefined, butlerTick: () => null });
  const r = triageGreen('0.0.0-sim', CELLS, sources);
  const by = Object.fromEntries(r.rows.judge.map((row) => [row.id, row.readiness]));
  console.log(`GREEN-DOOR ${JSON.stringify({ readiness: by, counts: r.readinessCounts })}`);
  expect(by).toEqual({
    PASS: 'verified-pass',
    PRE: 'preexisting-only',
    PATH: 'unverified',
    MIS: 'head-mismatch',
    JUD: 'independent-fail',
    'SEAT-ASSIGN': 'independent-fail',
    'YAML-SEAT-ROLES': 'independent-fail',
    RAW: 'verified-pass',
    BAD: 'unverified',
    EMPTY: 'unverified',
    EXIT1: 'independent-fail',
    'PARTIAL-RECEIPT': 'independent-fail',
    'UNKEYED-JUD': 'verified-pass',
  });
  expect(r.readinessCounts).toEqual({ candidates: 13, verifiedSignable: 4, verifiedPass: 3, preexistingOnly: 1, unverified: 3, headMismatch: 1, independentFail: 5 });
  expect(r.rows.judge.find((row) => row.id === 'RAW')?.reason).toContain('FU: raw-output-per-file');
  expect(r.rows.judge.find((row) => row.id === 'UNKEYED-JUD')?.reason).toContain('이의');
  const text = renderGreenTriage(r);
  console.log(text);
  expect(text.split('\n')[0]).toBe('0.0.0-sim green-triage · judge 13 (verified-signable 4 · unverified 3 · blocked 6) · evidence 0 · supply 0');
  expect(text).toContain('(a) judge candidates — merged + receipt path: 13');
  expect(text).not.toContain('(a) judge now');
  // Controller never claims same-head PASS or batch sign from path-only / unverified candidates alone.
  const pathOnly = triageGreen('0.0.0-sim', [cell('PATH', 41003), cell('BAD', 41009), cell('EMPTY', 41010)], sources);
  const verdict = decideThroughput(snapshotFor(pathOnly.rows.judge.map((row) => ({
    cell: row.id,
    prs: row.mergedPrs,
    readiness: row.readiness,
    readinessDetail: row.readinessDetail,
  }))));
  expect(verdict.binding.kind).not.toBe('green-judge');
  expect(verdict.lever.actions).toEqual([]);
  expect(verdict.judgeReadiness?.verifiedSignable).toBe(0);
  expect(verdict.judgeReadiness?.unverified).toBe(3);
});

test('strict mode (evidenceStandard: null) keeps rawOutputMissing and unkeyed JUD FAIL as independent-fail', () => {
  const sources = readLiveGreenTriageSources({ dir: ROOT, gitLog: () => LOG, binding: () => undefined, butlerTick: () => null, evidenceStandard: null });
  const r = triageGreen('0.0.0-sim', CELLS, sources);
  const by = Object.fromEntries(r.rows.judge.map((row) => [row.id, row.readiness]));
  expect(by.RAW).toBe('independent-fail');
  expect(by['UNKEYED-JUD']).toBe('independent-fail');
  expect(by.PASS).toBe('verified-pass');
  expect(by.PRE).toBe('preexisting-only');
  expect(r.readinessCounts).toEqual({ candidates: 13, verifiedSignable: 2, verifiedPass: 1, preexistingOnly: 1, unverified: 3, headMismatch: 1, independentFail: 7 });
});

test('an unreadable lane directory → no candidate claims a receipt (never path ⇒ PASS)', () => {
  const r = triageGreen('0.0.0-sim', CELLS, readLiveGreenTriageSources({ dir: join(ROOT, 'missing'), gitLog: () => LOG, binding: () => undefined, butlerTick: () => null }));
  expect([r.counts.judge, r.readinessCounts?.verifiedSignable]).toEqual([0, 0]);
});
