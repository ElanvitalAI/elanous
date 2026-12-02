// OP-TURN-KPI-FIRST — kit/kpi-drop pure functions. Expectations are literals written here (rule 11): numbers, words and lines
// are spelled out, never rebuilt from the kit's own helpers.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { causeLine, delegationLine, dropDetail, kpiDropVerdict, kpiHeadLine, parseKpiDropPolicyText, pulseHeadLines, refusalTop, type TpRow } from './index.js';
import { firstClassRank, parseFirstClassPolicy } from '../first-class-lane/index.js';

const TARGETS_FILE = join(import.meta.dir, '../../../graphs/policies/throughput-targets.yaml');
const policy = parseKpiDropPolicyText(readFileSync(TARGETS_FILE, 'utf8'));
const T = { landsPerH: 20, greensPerH: 10 };
const row = (lands: number | null, greens: number | null, at = '2026-12-02T12:00:00Z'): TpRow =>
  ({ at, lands, greens, verdict: 'hot-file-churn', lever: 'L-HOT-LANE', actor: 'machine', owner: 'authors · land graph', signal: 'churn 32 in 2h' });

describe('policy (throughput-targets.yaml drop)', () => {
  test('the shipped drop block parses: 50% · 2 in a row · P0 · priority 1 · top 3 · 2 h', () => {
    expect(policy).toEqual({ belowRatio: 0.5, consecutive: 2, severity: 'P0', mailPriority: 1, causeTop: 3, causeWindowMin: 120 });
  });
  test('a missing or bad value is refused (no invented threshold)', () => {
    expect(() => parseKpiDropPolicyText('targets: { lands_per_hour: 20 }')).toThrow('drop block missing');
    expect(() => parseKpiDropPolicyText('drop: { below_ratio: 1.2, consecutive: 2, severity: P0, mail_priority: 1, cause_top: 3, cause_window_min: 120 }')).toThrow('below_ratio must be < 1');
    expect(() => parseKpiDropPolicyText('drop: { below_ratio: 0.5, consecutive: 0, severity: P0, mail_priority: 1, cause_top: 3, cause_window_min: 120 }')).toThrow('invalid drop.consecutive');
  });
});

describe('kpiDropVerdict', () => {
  test('lands under 10 (= 20 × 0.5) twice in a row → open on lands', () => {
    const v = kpiDropVerdict([row(12, 11), row(8, 11), row(6, 11)], T, policy);
    expect(v.open).toBe(true);
    expect(v.dropped).toEqual([{ kpi: 'lands', value: 6, target: 20, line: 10 }]);
  });
  test('greens 1/10 twice in a row → open on greens (12:32Z 실측 꼴)', () => {
    const v = kpiDropVerdict([row(13, 1), row(13, 1)], T, policy);
    expect(v.dropped).toEqual([{ kpi: 'greens', value: 1, target: 10, line: 5 }]);
  });
  test('once is not twice · back above the line closes · exactly the line is not below', () => {
    expect(kpiDropVerdict([row(15, 9), row(6, 9)], T, policy).open).toBe(false);
    expect(kpiDropVerdict([row(6, 9), row(6, 9), row(11, 9)], T, policy).open).toBe(false);
    expect(kpiDropVerdict([row(10, 5), row(10, 5)], T, policy).open).toBe(false);
  });
  test('an unmeasured row is skipped, never counted as down or up', () => {
    expect(kpiDropVerdict([row(6, 9), row(null, 9), row(7, 9)], T, policy).dropped.map((d) => d.kpi)).toEqual(['lands']);
    expect(kpiDropVerdict([row(null, null), row(6, null)], T, policy).open).toBe(false);
  });
});

describe('cause · detail · first lines', () => {
  const refusals = [...Array(41).fill({ cls: 'ratchet-preflight' }), ...Array(9).fill({ cls: 'merge-conflict' }), { cls: 'stale-head' }, { cls: 'no-receipt' }];
  test('refusal distribution top N, most first', () => {
    expect(refusalTop(refusals, 3)).toEqual([{ cls: 'ratchet-preflight', count: 41 }, { cls: 'merge-conflict', count: 9 }, { cls: 'no-receipt', count: 1 }]);
  });
  test('cause line · unmeasured = ?', () => {
    expect(causeLine({ refusals, slots: 3, idleHands: 32, windowMin: 120 }, 2)).toBe('거절 ratchet-preflight 41·merge-conflict 9 (2h) · 슬롯 3 · 유휴 손 32');
    expect(causeLine({ refusals: null, slots: null, idleHands: null, windowMin: 120 }, 2)).toBe('거절 ? · 슬롯 ? · 유휴 손 ?');
  });
  test('incident detail names the fallen KPI, the binding constraint → lever (owner) and the candidates', () => {
    const v = kpiDropVerdict([row(6, 11), row(5, 11)], T, policy);
    expect(dropDetail(v, policy, { refusals, slots: 3, idleHands: 32, windowMin: 120 }))
      .toBe('KPI 하락 — 착지 5/20h (기준 10 밑 2회 연속) · 묶는 병목 hot-file-churn → L-HOT-LANE (주인 authors · land graph) · 원인 후보: 거절 ratchet-preflight 41·merge-conflict 9·no-receipt 1 (2h) · 슬롯 3 · 유휴 손 32');
  });
  test('bulletin first line: values · trend · cause · owner · open incident', () => {
    expect(kpiHeadLine([row(8, 2), row(5, 2)], T, true))
      .toBe('KPI 착지 5/20h (▼3) · 초록 2/10h (→) · 가장 큰 하락 원인 hot-file-churn — churn 32 in 2h · 주인 authors · land graph · ⚠ KPI 하락 사건 열림(주인 OP)');
    expect(kpiHeadLine([], null, false)).toBe('KPI 착지 ?/?h · 초록 ?/?h · 가장 큰 하락 원인 ? · 주인 ?');
  });
  test('pulse first line ⊕ the wake line for a machine lever · an OP lever has no wake line', () => {
    const base = { lands: 13, greens: 1, targets: T, binding: 'hot-file-churn', lever: 'L-HOT-LANE', actor: 'machine', owner: 'authors · land graph', wake: 'TRAIN-MANAGER' };
    expect(pulseHeadLines(base, true)).toEqual([
      '[pulse 첫 줄] 착지 13/20 · 초록 1/10 · 묶는 병목 hot-file-churn · 손잡이 L-HOT-LANE (기계) · 주인 authors · land graph · ⚠ KPI 하락 사건 열림 — 이 턴은 이것부터',
      "기계 손잡이 L-HOT-LANE — OP 가 손으로 하지 않는다. 기계 카드가 안 움직이면 주인 깨우기: eln msg post --from OP --to TRAIN-MANAGER --kind request --body 'L-HOT-LANE 처리 — hot-file-churn'",
    ]);
    expect(pulseHeadLines({ ...base, binding: 'land-slots', lever: 'L-SLOTS', actor: 'op', owner: 'OP', wake: 'GUARDIAN' }, false))
      .toEqual(['[pulse 첫 줄] 착지 13/20 · 초록 1/10 · 묶는 병목 land-slots · 손잡이 L-SLOTS (OP) · 주인 OP']);
  });
  test('delegation line folds hand questions to one owner', () => {
    expect(delegationLine([31, 32, 33], 'COS')).toBe("손 질문 3통 → 위임 COS (OP 가 직접 답하지 않는다 · 주인 = cos-door signal_owner_batch): #31 #32 #33 — eln msg post --from OP --to COS --kind request --body '손 질문 위임: #31 #32 #33'");
  });
});

describe('first-class reason order (first-class-decision-lane.yaml reason_order)', () => {
  test('crown → incident → card → deadline · unknown values dropped · empty → default', () => {
    const p = parseFirstClassPolicy(readFileSync(join(import.meta.dir, '../../../graphs/policies/first-class-decision-lane.yaml'), 'utf8'));
    expect([firstClassRank('crown', p), firstClassRank('incident', p), firstClassRank('card', p), firstClassRank('deadline', p)]).toEqual([0, 1, 2, 3]);
    expect(parseFirstClassPolicy('reason_order: [incident, bogus, crown]').reasonOrder).toEqual(['incident', 'crown']);
    expect(firstClassRank('card', parseFirstClassPolicy('reason_order: [incident, crown]'))).toBe(2);
  });
});
