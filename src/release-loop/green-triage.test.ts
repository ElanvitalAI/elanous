import { expect, test } from 'bun:test';
import type { ChecklistItem } from './checklist.js';
import { dispatchReleaseStatus } from '../domains/release-tool.js';
import { evidencePrRefs, newestLanes, parseMergeLog, readGreenTriageSources, receiptFor, renderGreenTriage, triageGreen } from './green-triage.js';

const SHA_A = 'a'.repeat(40), SHA_B = 'b'.repeat(40), SHA_C = 'c'.repeat(40);
const FAKE_GIT_LOG = [
  `${SHA_A}\ttui: sticky scrollback (TUI-STICKY) (#39933)`,
  `${SHA_B}\tfeat: ledger fix (#39905)`,
  `${SHA_C}\tdocs: mentions (#11111) in the middle only`,
  'not-a-sha\tbroken (#39000)',
].join('\n');

function cell(id: string, evidence: string, status: ChecklistItem['status'] = 'yellow'): ChecklistItem {
  return { id, title: id, status, evidence, owner: 'TC', updatedAt: '2026-11-24T00:00:00Z', updatedBy: 'OP' };
}

const FIXTURE: ChecklistItem[] = [
  cell('JUDGE-BY-EVIDENCE', '#39933 f6feaa55f3b7 착지(merged) · receipt seat-state/RES/evidence/PREGATE-GREEN/39933-0123456789ab-msb1/receipt.json'),
  cell('JUDGE-BY-LANE', 'PR #39905 merged · 실측 영수증 따로'),
  cell('EVIDENCE-ONLY', '#39933 착지(merged) · 실측 영수증 따로 ⏎ RES #113009 우편'),
  cell('SUPPLY-OPEN-PR', '진행: PR #39999 · head 53e9139fc002'),
  cell('SUPPLY-NO-PR', ''),
  cell('SUPPLY-MID-SUBJECT', 'see #11111'),
  cell('ALREADY-GREEN', '#39933 receipt.json', 'green'),
];

test('merge log: only a trailing (#N) on a 40-hex sha line is a merged PR', () => {
  const merged = parseMergeLog(FAKE_GIT_LOG);
  expect([...merged.entries()]).toEqual([[39933, SHA_A], [39905, SHA_B]]);
});

test('evidence refs: #N · PR #N · (#N) · pull/N; html entities and path segments are not refs', () => {
  expect(evidencePrRefs('#38414 x · PR #38415 · (#38416) · https://github.com/o/r/pull/38417 · &#39000; · a/#39001')).toEqual([38414, 38415, 38416, 38417]);
});

test('board PR references are deduplicated and still require a merge log entry', () => {
  expect(evidencePrRefs('the colour #2563EB and #171717, and #46597 · #46598@abc #46599에서')).toEqual([171717, 46597, 46598, 46599]);
  expect(evidencePrRefs('#123 pr:46595 merged:46596@abcdef pr:123')).toEqual([123, 46595, 46596]);
  const result = triageGreen('0.4.16', [cell('LANDED', 'pr:39933'), cell('OPEN', 'merged:39999@abcdef')], {
    merged: parseMergeLog(FAKE_GIT_LOG), greenLanes: [],
  });
  expect(result.rows.evidence.map(row => row.id)).toEqual(['LANDED']);
  expect(result.rows.supply.map(row => row.id)).toEqual(['OPEN']);
});

test('fixture checklist + fake git log → three buckets', () => {
  const result = triageGreen('0.3.35', FIXTURE, { merged: parseMergeLog(FAKE_GIT_LOG), greenLanes: ['39905-fedcba987654-msb1', 'x-0123456789ab-msb1'] });
  expect(result.counts).toEqual({ judge: 2, evidence: 1, supply: 3 });
  expect(result.rows.judge.map((row) => [row.id, row.receipt])).toEqual([
    ['JUDGE-BY-EVIDENCE', 'seat-state/RES/evidence/PREGATE-GREEN/39933-0123456789ab-msb1/receipt.json'],
    ['JUDGE-BY-LANE', 'PREGATE-GREEN/39905-fedcba987654-msb1'],
  ]);
  expect(result.rows.evidence.map((row) => [row.id, row.mergedPrs])).toEqual([['EVIDENCE-ONLY', [39933]]]);
  expect(result.rows.supply.map((row) => [row.id, row.reason])).toEqual([
    ['SUPPLY-OPEN-PR', 'no merged PR (cited #39999)'],
    ['SUPPLY-NO-PR', 'no PR in evidence'],
    ['SUPPLY-MID-SUBJECT', 'no merged PR (cited #11111)'],
  ]);
  const text = renderGreenTriage(result, 1);
  expect(text.split('\n')).toEqual([
    '0.3.35 green-triage · judge 2 · evidence 1 · supply 3',
    '(a) judge now — merged + receipt: 2',
    '  JUDGE-BY-EVIDENCE · #39933 · #39933 merged aaaaaaaaaaaa · receipt seat-state/RES/evidence/PREGATE-GREEN/39933-0123456789ab-msb1/receipt.json · TC',
    '  … 1 more (--json for all)',
    '(b) produce evidence — merged, no receipt: 1',
    '  EVIDENCE-ONLY · #39933 · #39933 merged · no receipt — produce evidence (sim/test/ops world + synthetic events) · TC',
    '(c) supply — no merged PR: 3',
    '  SUPPLY-OPEN-PR · - · no merged PR (cited #39999) · TC',
    '  … 2 more (--json for all)',
  ]);
});

test('a receipt path bound to another PR does not count', () => {
  const result = triageGreen('0.3.35', [cell('OTHER', '#39933 merged · PREGATE-GREEN/39905-0123456789ab-msb1')], { merged: parseMergeLog(FAKE_GIT_LOG), greenLanes: [] });
  expect(result.counts).toEqual({ judge: 0, evidence: 1, supply: 0 });
});

test('readGreenTriageSources uses injected git log and lanes', () => {
  const sources = readGreenTriageSources({ gitLog: () => FAKE_GIT_LOG, greenLanes: () => ['39933-0123456789ab-minim5'] });
  expect(sources.merged.size).toBe(2);
  expect(sources.greenLanes).toEqual(['39933-0123456789ab-minim5']);
});

test('release_status action=green-triage answers from the checklist and injected sources', () => {
  const out = dispatchReleaseStatus({ action: 'green-triage', version: '0.3.35' }, {
    checklist: (version) => ({ version, released: '0.3.34', dev: '0.3.35-dev.0', items: FIXTURE, history: [] }),
    greenTriageSources: () => ({ merged: parseMergeLog(FAKE_GIT_LOG), greenLanes: [] }),
  });
  expect(out.text.split('\n')[0]).toBe('0.3.35 green-triage · judge 1 · evidence 2 · supply 3');
  expect((out.structured.greenTriage as { counts: unknown }).counts).toEqual({ judge: 1, evidence: 2, supply: 3 });
});

test('a shallow history is flagged in the result and the rendered head', () => {
  const result = triageGreen('0.3.35', [cell('OLD', '#100 merged')], { merged: new Map(), greenLanes: [], history: { repo: '/w', shallow: true } });
  expect(result.warnings).toEqual(['shallow git history (/w) — merges older than its first commit read as supply']);
  expect(renderGreenTriage(result).split('\n').slice(0, 2)).toEqual([
    '0.3.35 green-triage · judge 0 · evidence 0 · supply 1',
    '⚠ shallow git history (/w) — merges older than its first commit read as supply',
  ]);
});

test('JUD-LOOP-SIGN: the butler queue splits «judge now» — butler / JUD stay · an evidence gap moves to (b) with the butler reason', () => {
  const items = [
    cell('BUTLER-SIGNS', '#39933 merged · PREGATE-GREEN/39933-0123456789ab-lanehost'),
    cell('SEC-CELL', '#39933 merged · PREGATE-GREEN/39933-0123456789ab-lanehost'),
    cell('X-E4', '#39905 merged · PREGATE-GREEN/39905-0123456789ab-lanehost'),
  ];
  const butlerQueue = { at: '2026-11-29T02:00:00.000Z', rows: [
    { cell: 'SEC-CELL', lane: 'jud' as const, reason: 'security-4' as const, why: 'remote-exec' },
    { cell: 'X-E4', lane: 'evidence' as const, reason: 'missing' as const, why: 'E4 cell: its own E4 evidence run' },
  ] };
  const result = triageGreen('0.3.40', items, { merged: parseMergeLog(FAKE_GIT_LOG), greenLanes: [], butlerQueue });
  expect(result.counts).toEqual({ judge: 2, evidence: 1, supply: 0 });
  expect(result.rows.judge.map((row) => [row.id, row.judge ?? null, row.butlerReason ?? null])).toEqual([['BUTLER-SIGNS', 'butler', null], ['SEC-CELL', 'butler', 'security-4']]);
  expect(result.rows.evidence.map((row) => [row.id, row.reason])).toEqual([['X-E4', '#39905 merged + receipt · butler: missing — E4 cell: its own E4 evidence run']]);
  expect(renderGreenTriage(result).split('\n')[1]).toBe('(a) judge now — merged + receipt: 2 (butler 2 · JUD 0)');
});

test('JUD-LOOP-SIGN: no butler queue → judge rows unsplit (no lane) · a stale queue note is a warning', () => {
  const items = [cell('A', '#39933 merged · PREGATE-GREEN/39933-0123456789ab-lanehost')];
  const plain = triageGreen('0.3.40', items, { merged: parseMergeLog(FAKE_GIT_LOG), greenLanes: [] });
  expect(plain.rows.judge.map((row) => row.judge ?? null)).toEqual([null]);
  const stale = triageGreen('0.3.40', items, { merged: parseMergeLog(FAKE_GIT_LOG), greenLanes: [], butlerQueue: null, butlerQueueNote: 'judge butler queue stale (40 min > 30) — lanes not applied' });
  expect(stale.warnings).toEqual(['judge butler queue stale (40 min > 30) — lanes not applied']);
});

test('BOARD-READ-ONCE: the last-named GREEN lane of a PR is the same from the names and from the table made of them', () => {
  const names = ['39933-0123456789ab-b', '39933-0123456789ab-a', '399330-ffffffffffff-a', '39933-short-z', '1-aaaaaaaaaaaa-x'];
  for (const pr of [39933, 399330, 1, 2]) expect(receiptFor(pr, '', newestLanes(names))).toBe(receiptFor(pr, '', names));
  expect(receiptFor(39933, '', names)).toBe('PREGATE-GREEN/39933-0123456789ab-b');
  expect(receiptFor(2, '', names)).toBeNull();
});
