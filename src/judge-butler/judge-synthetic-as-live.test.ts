// JUDGE-SYNTHETIC-AS-LIVE (대표 11-30 05:5x «합성 이벤트까지 쳐서 green 으로 인정 · 진짜 live 가 필요한 것은 많지 않아야»).
// A cell citing no PR whose done criterion reads as a live measurement or a synthetic event closes on its own E4 run line
// (layers test · sim · ops-synthetic) — the synthetic event is the same evidence as live. A cell citing a PR still needs the
// baseline. Expectations are independent literals (rule 11).
import { describe, expect, test } from 'bun:test';
import { judgeCell, simEvidenceLine, type CellIn } from './done-when.js';
import { cellFingerprint } from './body.js';
import { loadSimEvidencePolicy, syntheticOrLiveMarker } from '../kit/requirement-judge/sim-evidence.js';

const line = (layer: string, id: string, rc = 0) =>
  `E4 ${layer} 층 — runId ev-20261130-1 · event: checklist.evidence.run · 2026-11-30T06:20:00Z · host synth-host · 칸 ${id} · 명령: bun test src/x/y.test.ts · rc ${rc}`;
const cell = (id: string, criterion: string, evidence: string): CellIn =>
  ({ id, title: id, status: 'yellow', owner: 'TC', evidence, doneCriterion: criterion, updatedAt: '2026-11-30T05:00:00.000Z', updatedBy: 'TC' });
const none = new Map();

describe('JUDGE-SYNTHETIC-AS-LIVE — judgeCell', () => {
  test('a no-PR cell with a live criterion signs on its own test-universe E4 run', () => {
    expect(judgeCell(cell('OPS-PULSE-24H', '운영 실측 3회 연속 무사고', line('test', 'OPS-PULSE-24H')), none))
      .toEqual({ kind: 'sign', why: 'E4 ev-20261130-1 rc 0 (own synthetic evidence run · no PR · live-equivalent «운영 실측»)', evidence: ['E4:ev-20261130-1'], e4: 'ev-20261130-1' });
  });
  test('an ops-synthetic layer line counts like test', () => {
    const v = judgeCell(cell('WAKE-REAL-EVENT', 'live 사건 발생 대기 2회', line('ops-synthetic', 'WAKE-REAL-EVENT')), none);
    expect(v.kind).toBe('sign');
    expect(v.kind === 'sign' && v.why).toBe('E4 ev-20261130-1 rc 0 (own synthetic evidence run · no PR · live-equivalent «발생 대기»)');
  });
  test('a no-PR cell rewritten to a synthetic-event criterion signs', () => {
    expect(judgeCell(cell('SYN-REWRITE', '합성 이벤트 E4 영수(우주·명령·결과)', line('sim', 'SYN-REWRITE')), none).kind).toBe('sign');
  });
  test('a no-PR cell whose criterion is neither live nor synthetic stays missing (a code cell needs its PR)', () => {
    expect(judgeCell(cell('DOC-TABLE', 'deliver the table in docs', line('test', 'DOC-TABLE')), none))
      .toEqual({ kind: 'missing', why: 'no PR in evidence', missing: ['merged PR'] });
  });
  test('no E4 line → missing', () => {
    expect(judgeCell(cell('OPS-PULSE-24H', '운영 실측 3회', 'claimed by TC'), none)).toEqual({ kind: 'missing', why: 'no PR in evidence', missing: ['merged PR'] });
  });
  test('rc 1 is not a receipt', () => {
    expect(judgeCell(cell('OPS-PULSE-24H', '운영 실측 3회', line('test', 'OPS-PULSE-24H', 1)), none).kind).toBe('missing');
  });
  test('another cell\'s E4 line is not this cell\'s', () => {
    expect(judgeCell(cell('OPS-PULSE-24H', '운영 실측 3회', line('test', 'OPS-PULSE-24H-B')), none).kind).toBe('missing');
  });
  test('a cell citing an unmerged PR still needs that PR (no synthetic shortcut)', () => {
    expect(judgeCell(cell('OPS-PR-CELL', '운영 실측 3회', `#40001\n${line('test', 'OPS-PR-CELL')}`), none))
      .toEqual({ kind: 'missing', why: 'no merged PR among #40001', missing: ['merged PR'] });
  });
  test('an unknown layer is not read', () => {
    expect(simEvidenceLine(cell('L', '운영 실측', line('prod', 'L')))).toBe(null);
    expect(simEvidenceLine(cell('L', '운영 실측', line('ops-synthetic', 'L')))).toBe(line('ops-synthetic', 'L'));
  });
});

describe('JUDGE-SYNTHETIC-AS-LIVE — markers and fingerprint', () => {
  const p = loadSimEvidencePolicy();
  test('live as a word, not inside another word', () => {
    expect(syntheticOrLiveMarker('3 live turns in a row', p)).toBe('live');
    expect(syntheticOrLiveMarker('deliver the olive doc', p)).toBe(null);
    expect(syntheticOrLiveMarker('시험 우주에서 주입', p)).toBe('시험 우주');
    expect(syntheticOrLiveMarker('24시간 무사고', p)).toBe('24시간');
  });
  test('a no-PR synthetic sign is fingerprinted by its run (a new run lifts a veto)', () => {
    expect(cellFingerprint('OPS-PULSE-24H', { kind: 'sign', why: 'w', evidence: ['E4:ev-20261130-1'], e4: 'ev-20261130-1' })).toBe('E4:ev-20261130-1');
    expect(cellFingerprint('CODE-CELL', { kind: 'sign', why: 'w', evidence: ['#40001@abc PREGATE-GREEN/x focused exit 0', 'E4:r'], e4: 'r' })).toBe('#40001@abc PREGATE-GREEN/x focused exit 0');
  });
});
