/**
 * OP-PURPOSE-ANCHOR-CONVENE — the pure parts: the policy (graphs/policies/op-purpose.yaml), the drop → ONE bottleneck stage + its
 * liaison-map owner, the 3-axis block, the readjust demand (quiet after a kept action · the last miss), the turn-end judge and the
 * kpi_drop_actioned_ratio. Expectations are literals (rule 11) — owners, lines and numbers are spelled out here.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  bottleneckOf, decideDemand, expireStale, hasActionFields, judgeReadjust, kpiDrops, noActionReason, parseOpPurposePolicyText,
  readjustKpi, readjustKpiLine, renderOpPurposeBlock, type OpPurposeFacts, type ReadjustRow,
} from './index.js';
import { loadLiaisonMap, REPO_ROOT, type Situation } from '../liaison/index.js';

const POLICY = parseOpPurposePolicyText(readFileSync(join(REPO_ROOT, 'graphs', 'policies', 'op-purpose.yaml'), 'utf8'));
const MAP = loadLiaisonMap();
const NOW = new Date(Date.parse('2026-12-04T07:00:00Z'));
/** every other measured stage meets its want (readyCells 20 · idleHands 0 · pregate 0) — 착지 5 vs ≥ 20 (gap 0.75) is the weakest → TRAIN-MANAGER. */
const DROP: Situation = { at: '2026-12-04T06:58:00Z', landsPerH: 5, greensPerH: 7, targets: { lands_per_hour: 20, greens_per_hour: 10 }, slots: 3, readyPrs: 20, idleHands: 0, blockedHands: 0, blockedBy: {}, readyCells: 20, awaitingPregate: 0, judgeWaitMin: null, openIncidents: 1, reviewWaiting: null, reviewSlots: null };
const OK: Situation = { ...DROP, landsPerH: 22, greensPerH: 12 };
const facts = (s: Situation | null, over: Partial<OpPurposeFacts> = {}): OpPurposeFacts => ({
  at: '2026-12-04T06:59:00Z',
  org: { unownedCells: 4, handsOverSla: { total: 3, byOwner: [['TC', 2], ['DSP', 1]] }, decisionsWaiting: { total: 2, oldestMin: 95, byOwner: [['OP', 2]] } },
  situation: s, why: null,
  delivery: { opInbound: 18, opInboundPerH: 18, cosSharePct: 61 },
  ...over,
});
const row = (over: Partial<ReadjustRow> = {}): ReadjustRow => ({ id: '2026-12-04T06:40:00.000Z:s1', at: '2026-12-04T06:40:00.000Z', seat: 'OP', session: 's1', stage: '착지', owner: 'TRAIN-MANAGER',
  drops: '착지 5/20 · 초록 7/10', outcome: 'pending', judgedAt: null, reason: null, ref: null, ...over });

describe('policy — every value from graphs/policies/op-purpose.yaml', () => {
  test('the shipped file parses to the fixed literals', () => {
    // 출처: #42721 — the literals are graphs/policies/op-purpose.yaml as shipped (cache 300 · decision wait 30 · reason 4 · quiet 30 · stale 60)
    expect(POLICY).toEqual({ seats: ['OP'], cacheMaxAgeSec: 300, window: '1h', decisionWaitMin: 30, belowRatio: 1, ledger: 'snapshots/op-readjust.jsonl',
      actionFields: ['원인', '행동', '기한'], noActionMarkers: ['조치 없음:', 'no action:'], minReasonChars: 4, quietAfterKeptMin: 30, stalePendingMin: 60 }); // 출처: #42721 graphs/policies/op-purpose.yaml
  });
  test('a missing block or a «..» ledger throws (no invented number)', () => {
    expect(() => parseOpPurposePolicyText('schema: op-purpose/1\nseats: [OP]\n')).toThrow('org / kpi / contract block missing');
    expect(() => parseOpPurposePolicyText(readFileSync(join(REPO_ROOT, 'graphs', 'policies', 'op-purpose.yaml'), 'utf8').replace('snapshots/op-readjust.jsonl', '../x.jsonl'))).toThrow('invalid contract.ledger');
  });
});

describe('drop → ONE bottleneck stage + its liaison-map owner', () => {
  test('착지 5/20 · 초록 7/10 are both below; the weakest measured stage is 착지 → TRAIN-MANAGER', () => {
    expect(kpiDrops(DROP, POLICY)).toEqual([{ kpi: 'lands', label: '착지', value: 5, target: 20 }, { kpi: 'greens', label: '초록', value: 7, target: 10 }]);
    expect(bottleneckOf(MAP, DROP, kpiDrops(DROP, POLICY))).toEqual({ stage: '착지', owner: 'TRAIN-MANAGER', detail: 'lands_per_hour 5 (기준 ≥ 20)' });
  });
  test('ready cells 3 (≥ 20 wanted) is a bigger gap than lands — the bottleneck moves upstream to 공급 → BRD', () => {
    const s = { ...DROP, readyCells: 3, landsPerH: 15 };
    expect(bottleneckOf(MAP, s, kpiDrops(s, POLICY))).toEqual({ stage: '공급', owner: 'BRD', detail: 'ready_cells 3 (기준 ≥ 20)' });
  });
  test('no drop → no bottleneck', () => {
    expect(kpiDrops(OK, POLICY)).toEqual([]);
    expect(bottleneckOf(MAP, OK, [])).toBeNull();
  });
});

describe('the 3-axis block', () => {
  test('a drop: header first · 조직 · KPI with the owner · 전달 구조 · the readjust contract line', () => {
    const decision = decideDemand({ facts: facts(DROP), map: MAP, policy: POLICY, rows: [], seat: 'OP', session: 's1', now: NOW });
    const text = renderOpPurposeBlock({ facts: facts(DROP), map: MAP, policy: POLICY, decision, now: NOW });
    expect(text.split('\n')).toEqual([
      '## OP 3축 지금 값 (OP-PURPOSE · 조직·KPI·전달 구조가 낱건보다 먼저 · 사실 06:59Z · 5분 캐시)',
      '- 조직: 주인 없는 칸 4 · SLA 넘긴 ✋ 3 (TC 2 · DSP 1) · 결정 대기(30분+) 2 (가장 오래 95분 · OP 2)',
      '- KPI: 착지 5/20h ↓ · 초록 7/10h ↓ · 병목 단계 = 착지 → 주인 TRAIN-MANAGER (lands_per_hour 5 (기준 ≥ 20))',
      '- 전달 구조: OP 수신 18/h (1h 18통) · COS 경유 61% · 미답 결정 2',
      "- ⚖ 재조정 계약: 착지 5/20 · 초록 7/10 이 기준 밑 — 이 턴은 둘 중 하나로 끝낸다: ① 병목 주인 TRAIN-MANAGER(착지)에게 소집·배정 우편 `eln msg post --from OP --to TRAIN-MANAGER --kind request --body '원인=… · 행동=… · 기한=…'` ② 답 마지막 줄 «조치 없음: <이유>». 둘 다 없으면 누락으로 집계된다(eln fed kpi · kpi_drop_actioned_ratio).",
    ]);
    expect(decision.demand).toEqual(row({ id: '2026-12-04T07:00:00.000Z:s1', at: '2026-12-04T07:00:00.000Z' }));
  });
  test('an open «왜?» card to the same owner is shown and the contract says so (no duplicate ask)', () => {
    const f = facts(DROP, { why: { to: 'TRAIN-MANAGER', stage: '착지', askedAt: '2026-12-04T06:48:00Z', answeredAt: null, escalatedAt: null } });
    const decision = decideDemand({ facts: f, map: MAP, policy: POLICY, rows: [], seat: 'OP', session: 's1', now: NOW });
    const text = renderOpPurposeBlock({ facts: f, map: MAP, policy: POLICY, decision, now: NOW });
    expect(text).toContain(' · 왜? 카드 → TRAIN-MANAGER 답 대기 12분');
    expect(text).toContain('(왜? 카드가 이미 TRAIN-MANAGER 에게 가 있다 — 새 우편은 기한·주인 교체·행동 지시로)');
  });
  test('unread facts print «?» — never an invented 0', () => {
    const f: OpPurposeFacts = { at: '2026-12-04T06:59:00Z', org: { unownedCells: null, handsOverSla: null, decisionsWaiting: null }, situation: null, why: null, delivery: { opInbound: null, opInboundPerH: null, cosSharePct: null } };
    const text = renderOpPurposeBlock({ facts: f, map: MAP, policy: POLICY, decision: { demand: null, quietBy: null, lastMiss: null }, now: NOW });
    expect(text.split('\n').slice(1)).toEqual([
      '- 조직: 주인 없는 칸 ? · SLA 넘긴 ✋ ? · 결정 대기(30분+) ?',
      '- KPI: 착지 ?/?h · 초록 ?/?h (situation.json 못 읽음)',
      '- 전달 구조: OP 수신 ?/h (1h ?통) · COS 경유 ? · 미답 결정 ?',
      '- ⚖ 재조정: KPI 기준 충족 — 낱건은 주인에게 넘기고 조직·전달 구조를 본다',
    ]);
  });
});

describe('readjust demand — quiet after a kept action · the last miss is carried', () => {
  test('the same stage→owner kept 10 minutes ago → no new demand · the block says «조치됨»', () => {
    const keptRow = row({ outcome: 'actioned', judgedAt: '2026-12-04T06:50:00.000Z', ref: 'msg:9001' });
    const decision = decideDemand({ facts: facts(DROP), map: MAP, policy: POLICY, rows: [keptRow], seat: 'OP', session: 's2', now: NOW });
    expect(decision.demand).toBeNull();
    expect(renderOpPurposeBlock({ facts: facts(DROP), map: MAP, policy: POLICY, decision, now: NOW }))
      .toContain('- ⚖ 재조정: 착지→TRAIN-MANAGER 조치됨 06:50Z (msg:9001) · 30분 안 재요구 없음 — 낱건은 주인에게 넘긴다');
  });
  test('kept 31 minutes ago → demanded again', () => {
    const keptRow = row({ outcome: 'actioned', judgedAt: '2026-12-04T06:29:00.000Z', ref: 'msg:9001' });
    expect(decideDemand({ facts: facts(DROP), map: MAP, policy: POLICY, rows: [keptRow], seat: 'OP', session: 's2', now: NOW }).demand?.owner).toBe('TRAIN-MANAGER');
  });
  test('a missed turn rides the next block as «직전 누락» until a kept row follows it', () => {
    const miss = row({ outcome: 'missed', judgedAt: '2026-12-04T06:41:00.000Z' });
    const decision = decideDemand({ facts: facts(DROP), map: MAP, policy: POLICY, rows: [miss], seat: 'OP', session: 's2', now: NOW });
    expect(renderOpPurposeBlock({ facts: facts(DROP), map: MAP, policy: POLICY, decision, now: NOW }))
      .toContain('- ⚠ 직전 누락: 06:40Z 착지→TRAIN-MANAGER (착지 5/20 · 초록 7/10) — 조치도 «조치 없음:» 도 없이 끝났다 · 이번 턴에 닫아라');
    const after = decideDemand({ facts: facts(DROP), map: MAP, policy: POLICY, rows: [miss, row({ id: 'k', outcome: 'no-action', judgedAt: '2026-12-04T06:20:00.000Z', reason: '발행 창' })], seat: 'OP', session: 's2', now: NOW });
    expect(after.lastMiss).toBeNull();
  });
  test('no drop → no demand', () => {
    expect(decideDemand({ facts: facts(OK), map: MAP, policy: POLICY, rows: [], seat: 'OP', session: 's1', now: NOW }).demand).toBeNull();
  });
});

describe('turn-end judge', () => {
  test('a mail to the owner after the demand with 원인·행동·기한 = actioned', () => {
    const mails = [{ id: 9001, to: 'TRAIN-MANAGER', at: '2026-12-04T06:42:00Z', body: '원인=핫파일 직렬 대기 · 행동=hot lane 2칸 · 기한=07:15' }];
    expect(judgeReadjust(row(), '정리했다', mails, POLICY, NOW)).toEqual(row({ outcome: 'actioned', judgedAt: '2026-12-04T07:00:00.000Z', ref: 'msg:9001' }));
  });
  test('a mail missing 기한 (or to another seat) is not the action · «조치 없음: <이유>» is', () => {
    const mails = [{ id: 1, to: 'TRAIN-MANAGER', at: '2026-12-04T06:42:00Z', body: '원인=x · 행동=y' }, { id: 2, to: 'DSP', at: '2026-12-04T06:42:00Z', body: '원인=x · 행동=y · 기한=z' }];
    expect(hasActionFields(mails[0]!.body, POLICY)).toBe(false);
    expect(judgeReadjust(row(), '…\n조치 없음: 발행 창 06:00 전 착지 동결 아님 · 열차가 이미 수리 중', mails, POLICY, NOW))
      .toEqual(row({ outcome: 'no-action', judgedAt: '2026-12-04T07:00:00.000Z', reason: '발행 창 06:00 전 착지 동결 아님 · 열차가 이미 수리 중' }));
  });
  test('neither → missed (the flag) · a bare marker without a reason does not count', () => {
    expect(noActionReason('조치 없음:', POLICY)).toBeNull();
    expect(judgeReadjust(row(), 'PR #42001 캐시 검증 끝 · 조치 없음:', [], POLICY, NOW))
      .toEqual(row({ outcome: 'missed', judgedAt: '2026-12-04T07:00:00.000Z', reason: 'TRAIN-MANAGER 조치 우편(원인·행동·기한)도 «조치 없음:» 도 없음' }));
  });
  test('a pending row older than stale_pending_min becomes unjudged', () => {
    expect(expireStale([row({ at: '2026-12-04T05:59:00.000Z' })], POLICY, NOW)[0]!.outcome).toBe('unjudged');
    expect(expireStale([row()], POLICY, NOW)[0]!.outcome).toBe('pending');
  });
});

describe('kpi_drop_actioned_ratio', () => {
  test('(actioned + no-action) ÷ judged · the last miss named', () => {
    const rows = [row({ id: 'a', outcome: 'actioned' }), row({ id: 'b', outcome: 'no-action' }), row({ id: 'c', outcome: 'missed', at: '2026-12-04T06:45:00.000Z', stage: '공급', owner: 'BRD' }), row({ id: 'd', outcome: 'unjudged' })];
    const k = readjustKpi(rows, new Date(NOW.getTime() - 3_600_000), NOW);
    expect(k).toEqual({ demanded: 4, actioned: 1, noAction: 1, missed: 1, unjudged: 1, pending: 0, ratio: 0.67, lastMiss: { at: '2026-12-04T06:45:00.000Z', stage: '공급', owner: 'BRD' } });
    expect(readjustKpiLine(k)).toBe('OP readjust (kpi_drop_actioned_ratio): 67% (2/3) · actioned 1 · no-action 1 · missed 1 · unjudged 1 — last miss 06:45Z 공급→BRD');
    expect(readjustKpiLine(readjustKpi([], new Date(0), NOW))).toBe('OP readjust (kpi_drop_actioned_ratio): n/a (0/0) · actioned 0 · no-action 0 · missed 0');
  });
});
