/**
 * KPI-WHY «왜?» 카드 루프 (graphs/policies/kpi-why.yaml ⊕ why.ts ⊕ why-live.ts) — the drop's WHY is a forced card:
 * ask the weakest stage's owner · a three-element answer or nothing · unanswered → OP after 15 min · the same cause
 * three times → an upstream structural cell draft · answered cards recover when the drop clears. Expectations are
 * literals (rule 11) — owners, lines, keys and minutes are spelled out here.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { parseKpiWhyPolicy, parseKpiWhyPolicyText, parseWhyAnswer, upstreamDraft, whyAddressee, whyCardBody, whyCardKey, whyLoopKpiLine, whyLoopKpis, KPI_WHY_UPSTREAM_PREFIX, type WhyCardRow } from './why.js';
import { appendWhyCard, kpiWhyMail, readWhyCards, syncKpiWhy, writeWhyCards, type WhyMailPort } from './why-live.js';
import { loadLiaisonMap, type Situation } from '../liaison/index.js';
import type { TpRow } from './index.js';

const POLICY = parseKpiWhyPolicyText(`
why:
  reply_deadline_min: 15
  op_escalate_after_min: 15
  repeat_cause_cells: 3
  first_why_within_min: 30
  snapshot_ledger: snapshots/why-cards.jsonl
`);
const T = { landsPerH: 20, greensPerH: 10 };
const NOW = new Date(Date.parse('2026-12-02T12:47:00Z'));
const SINCE = '2026-12-02T12:32:00Z';
const ROWS: TpRow[] = [
  { at: '2026-12-02T12:00:00Z', lands: 7, greens: 7, verdict: 'hot-file-churn', lever: 'L-HOT-LANE', actor: 'machine', owner: 'authors · land graph' },
  { at: '2026-12-02T12:30:00Z', lands: 5, greens: 7, verdict: 'hot-file-churn', lever: 'L-HOT-LANE', actor: 'machine', owner: 'authors · land graph', signal: 'churn 32 in 2h' },
];
/** the liaison-map situation: every other stage meets its want (readyCells 20 · idleHands 0 · pregate 0) so 착지 (lands 5 vs ≥ 20 · gap 0.75 > 판정 0.3) is the weakest · owner = TRAIN-MANAGER (the R&R A). */
const SITUATION: Situation = { at: SINCE, landsPerH: 5, greensPerH: 7, targets: { lands_per_hour: 20, greens_per_hour: 10 }, slots: 3, readyPrs: 20, idleHands: 0, blockedHands: 0, blockedBy: {}, readyCells: 20, awaitingPregate: 0, judgeWaitMin: null, openIncidents: 1, reviewWaiting: null, reviewSlots: null };
const MAP = loadLiaisonMap();
const card = (over: Partial<WhyCardRow> = {}): WhyCardRow => ({ key: whyCardKey(SINCE), incident: SINCE, to: 'TRAIN-MANAGER', stage: '착지',
  askedAt: '2026-12-02T12:40:00Z', answeredAt: null, cause: null, escalatedAt: null, recoveredAt: null, upstreamDrafted: null, mailId: 101, ...over });

describe('kpi-why policy — every number from graphs/policies/kpi-why.yaml', () => {
  test('the shipped values parse to the fixed literals', () => {
    expect(POLICY).toEqual({ whyReplyDeadlineMin: 15, opEscalateAfterMin: 15, repeatCauseCells: 3, firstWhyWithinMin: 30, snapshotLedger: 'snapshots/why-cards.jsonl' });
  });
  test('a missing why block · a bad number · a climbing path all throw', () => {
    expect(() => parseKpiWhyPolicy({})).toThrow('why block missing');
    expect(() => parseKpiWhyPolicy({ why: { reply_deadline_min: 'x' } })).toThrow();
    expect(() => parseKpiWhyPolicy({ why: { reply_deadline_min: 15, op_escalate_after_min: -1 } })).toThrow();
    expect(() => parseKpiWhyPolicy({ why: { reply_deadline_min: 15, op_escalate_after_min: 15, repeat_cause_cells: 3, first_why_within_min: 30, snapshot_ledger: '../escape.jsonl' } })).toThrow();
    expect(parseKpiWhyPolicy(parse('why:\n  reply_deadline_min: 15\n  op_escalate_after_min: 15\n  repeat_cause_cells: 3\n  first_why_within_min: 30\n  snapshot_ledger: snapshots/why-cards.jsonl\n')).snapshotLedger).toBe('snapshots/why-cards.jsonl');
  });
});

describe('the ask — the weakest stage owner of the liaison map (한 장이 정본 · 중복 선언 0)', () => {
  test('whyAddressee: 착지 5/20h → TRAIN-MANAGER (stage 착지) · all stages fine → the tree root owner', () => {
    expect(whyAddressee(MAP!, SITUATION, 'OP')).toEqual({ to: 'TRAIN-MANAGER', stage: '착지' });
    const fine: Situation = { ...SITUATION, landsPerH: 20, greensPerH: 10, slots: 1, readyPrs: 20, idleHands: 0, readyCells: 20, awaitingPregate: 0, openIncidents: 0 };
    expect(whyAddressee(MAP!, fine, 'OP')).toEqual({ to: 'OP', stage: null });
  });
  test('whyCardBody: four fixed lines with the literal numbers', () => {
    const body = whyCardBody({ dropped: [{ kpi: 'lands', value: 5, target: 20, line: 10 }], last: ROWS[1]!, detectedAt: SINCE }, POLICY, { to: 'TRAIN-MANAGER', stage: '착지' });
    const l = body.split('\n');
    expect(l[0]).toBe('왜? 카드 — KPI 하락 (착지 5/20h · 12:32Z 열림)');
    expect(l[1]).toBe('가장 모자란 단계 착지의 주인 TRAIN-MANAGER 에게 묻는다 · 묶는 병목 hot-file-churn → L-HOT-LANE');
    expect(l[2]).toBe('15분 안에 한 줄씩 답하라: 원인 = … · 행동 = … · 근거 = <ref>');
    expect(l[3]).toBe('답은 이 우편의 스레드에 replyTo 로 — 15분 무답이면 OP 일급 카드로 승격된다');
  });
});

describe('the answer — 원인·행동·근거 셋 다 있어야 답이다', () => {
  test('a full answer parses · bullet lines parse · a half answer is null', () => {
    expect(parseWhyAnswer('원인 = hot-file churn · 행동 = L-HOT-LANE 이동 · 근거 = ledger:tp#12')).toEqual({ cause: 'hot-file churn', action: 'L-HOT-LANE 이동', ref: 'ledger:tp#12' });
    expect(parseWhyAnswer('- 원인: hot-file churn\n- 행동: L-HOT-LANE 이동\n- 근거: ledger:tp#12')).toEqual({ cause: 'hot-file churn', action: 'L-HOT-LANE 이동', ref: 'ledger:tp#12' });
    expect(parseWhyAnswer('원인 = hot-file churn · 행동 = L-HOT-LANE 이동')).toBeNull();
    expect(parseWhyAnswer('왜냐면 대충 잘될 겁니다')).toBeNull();
  });
});

describe('syncKpiWhy — one tick: ask · record · upstream · escalate · recover', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'kpi-why-')); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  const mails: { to: string; key: string; body: string; meta?: { mailKind?: string; actionRequired?: boolean; deadlineAt?: string; priority?: number } }[] = [];
  beforeEach(() => { mails.length = 0; });
  const mail: WhyMailPort = (input) => { mails.push({ to: input.to, key: input.key, body: input.body, ...(input.meta ? { meta: input.meta } : {}) }); return { id: 100 + mails.length }; };
  const deps = { policy: POLICY, dropPolicy: { belowRatio: 0.5, consecutive: 2, severity: 'high', mailPriority: 1, causeTop: 2, causeWindowMin: 120 }, targets: T, rows: ROWS, kpiOpen: { open: true, since: SINCE }, situation: SITUATION, map: MAP, mail };

  test('the open drop with no card asks the weakest stage owner once — request · 15 min deadline · ledger row with the mail id', () => {
    expect(syncKpiWhy(dir, NOW, deps)).toBe('asked');
    expect(mails.length).toBe(1);
    expect(mails[0]!.to).toBe('TRAIN-MANAGER');
    expect(mails[0]!.key).toBe(`kpi-why-card:${SINCE}`);
    expect(mails[0]!.meta!.mailKind).toBe('request');
    expect(mails[0]!.meta!.actionRequired).toBe(true);
    expect(mails[0]!.meta!.deadlineAt).toBe('2026-12-02T13:02:00.000Z');
    expect(mails[0]!.meta!.priority).toBe(1);
    const rows = readWhyCards(dir, POLICY);
    expect(rows.length).toBe(1);
    expect(rows[0]!.to).toBe('TRAIN-MANAGER');
    expect(rows[0]!.stage).toBe('착지');
    expect(rows[0]!.mailId).toBe(101);
    expect(rows[0]!.askedAt).toBe('2026-12-02T12:47:00.000Z');
    expect(syncKpiWhy(dir, NOW, { ...deps, cards: readWhyCards(dir, POLICY), answers: [] })).toBe('none'); // one ask per incident — the second tick stays silent
    expect(mails.length).toBe(1);
  });

  test('a full answer is recorded · a half answer is not', () => {
    const cards = [card()];
    expect(syncKpiWhy(dir, NOW, { ...deps, cards, answers: [{ at: '2026-12-02T12:50:00Z', from: 'TRAIN-MANAGER', body: '왜냐면 대충 잘될 겁니다' }] })).toBe('none');
    expect(cards[0]!.answeredAt).toBeNull();
    expect(syncKpiWhy(dir, NOW, { ...deps, cards, answers: [{ at: '2026-12-02T12:50:00Z', from: 'TRAIN-MANAGER', body: '원인 = hot-file churn\n행동 = L-HOT-LANE 이동\n근거 = ledger:tp#12' }] })).toBe('recorded');
    expect(cards[0]!.answeredAt).toBe('2026-12-02T12:50:00Z');
    expect(cards[0]!.cause).toBe('hot-file churn');
  });

  test('the same cause three times drafts the upstream cell — once, to the stage owner', () => {
    const cards = [card({ answeredAt: '2026-12-02T11:10:00Z', cause: 'hot-file churn', incident: '2026-12-02T11:02:00Z', key: whyCardKey('2026-12-02T11:02:00Z') }),
      card({ answeredAt: '2026-12-02T12:10:00Z', cause: 'hot-file churn', incident: '2026-12-02T12:02:00Z', key: whyCardKey('2026-12-02T12:02:00Z') }),
      card()];
    expect(syncKpiWhy(dir, NOW, { ...deps, cards, answers: [{ at: '2026-12-02T12:50:00Z', from: 'TRAIN-MANAGER', body: '원인 = hot-file churn\n행동 = L-HOT-LANE 이동\n근거 = ledger:tp#12' }] })).toBe('upstream');
    expect(cards[2]!.answeredAt).toBe('2026-12-02T12:50:00Z');
    expect(cards[2]!.upstreamDrafted).toBe('hot-file churn');
    const up = mails.filter((m) => m.key.startsWith(KPI_WHY_UPSTREAM_PREFIX));
    expect(up.length).toBe(1);
    expect(up[0]!.to).toBe('TRAIN-MANAGER');
    expect(up[0]!.body).toContain('상류 구조 칸 초안 — 같은 원인 «hot-file churn» 3회 반복');
    expect(up[0]!.body).toContain('11:02 · 12:02 · 12:32');
    expect(syncKpiWhy(dir, NOW, { ...deps, cards, answers: [] })).toBe('none'); // drafted once — the next tick does not repeat it
    expect(mails.filter((m) => m.key.startsWith(KPI_WHY_UPSTREAM_PREFIX)).length).toBe(1);
  });

  test('two times is not yet a structure change — no draft', () => {
    const cards = [card({ answeredAt: '2026-12-02T12:10:00Z', cause: 'hot-file churn', incident: '2026-12-02T12:02:00Z', key: whyCardKey('2026-12-02T12:02:00Z') }), card()];
    expect(syncKpiWhy(dir, NOW, { ...deps, cards, answers: [{ at: '2026-12-02T12:50:00Z', from: 'TRAIN-MANAGER', body: '원인 = hot-file churn\n행동 = L-HOT-LANE 이동\n근거 = ledger:tp#12' }] })).toBe('recorded');
    expect(mails.filter((m) => m.key.startsWith(KPI_WHY_UPSTREAM_PREFIX)).length).toBe(0);
  });

  test('15 minutes unanswered → the OP first-class request · 14 minutes → silence', () => {
    const early = [card({ askedAt: '2026-12-02T12:33:00Z' })];
    expect(syncKpiWhy(dir, NOW, { ...deps, kpiOpen: null, cards: early, answers: [] })).toBe('none');
    expect(mails.length).toBe(0);
    const late = [card({ askedAt: '2026-12-02T12:31:00Z' })];
    expect(syncKpiWhy(dir, NOW, { ...deps, kpiOpen: null, cards: late, answers: [] })).toBe('escalated');
    expect(mails.length).toBe(1);
    expect(mails[0]!.to).toBe('OP');
    expect(mails[0]!.meta!.mailKind).toBe('request');
    expect(mails[0]!.meta!.actionRequired).toBe(true);
    expect(mails[0]!.body.split('\n')[0]).toBe(`왜? 무답 승격 — KPI 하락 사건 ${SINCE} (착지 단계) · 받은 TRAIN-MANAGER 가 15분 안에 답하지 않았다`);
    expect(mails[0]!.body.split('\n')[1]).toBe('OP 결정으로 닫아라: 주인 교체 · 기한 연장 · 상류 구조 칸 승격 중 하나');
    expect(late[0]!.escalatedAt).toBe('2026-12-02T12:47:00.000Z');
    expect(syncKpiWhy(dir, NOW, { ...deps, kpiOpen: null, cards: late, answers: [] })).toBe('none'); // escalated once
    expect(mails.length).toBe(1);
  });

  test('the drop resolved → answered cards recover by themselves', () => {
    const cards = [card({ answeredAt: '2026-12-02T12:45:00Z', cause: 'hot-file churn' })];
    expect(syncKpiWhy(dir, NOW, { ...deps, kpiOpen: { open: false, since: SINCE }, cards, answers: [] })).toBe('recovered');
    expect(cards[0]!.recoveredAt).toBe('2026-12-02T12:47:00.000Z');
  });

  test('the ledger round-trips through the real temp state root', () => {
    appendWhyCard(dir, POLICY, card());
    const rows = readWhyCards(dir, POLICY);
    expect(rows.length).toBe(1);
    expect(rows[0]!.key).toBe(`kpi-why-card:${SINCE}`);
    writeWhyCards(dir, POLICY, rows.map((r) => ({ ...r, answeredAt: '2026-12-02T12:50:00Z' })));
    expect(readWhyCards(dir, POLICY)[0]!.answeredAt).toBe('2026-12-02T12:50:00Z');
    expect(readFileSync(join(dir, POLICY.snapshotLedger), 'utf8').split('\n').filter((l) => l.trim()).length).toBe(1);
  });
});

describe('the loop KPIs — 첫 카드 · 답률 · 답 뒤 회복 (literals)', () => {
  test('two cards: one answered+recovered asked in 7 min, one open', () => {
    const cards = [card({ askedAt: '2026-12-02T12:39:00Z', answeredAt: '2026-12-02T12:45:00Z', cause: 'hot-file churn', recoveredAt: '2026-12-02T13:05:00Z' }), card({ askedAt: '2026-12-02T13:40:00Z', incident: '2026-12-02T13:32:00Z', key: whyCardKey('2026-12-02T13:32:00Z'), mailId: 202 })];
    const k = whyLoopKpis(cards, POLICY);
    expect(k).toEqual({ firstWhyMin: 7, lateAsks: 0, answered: 1, asked: 2, recovered: 1 });
    expect(whyLoopKpiLine(k, POLICY)).toBe('왜? 루프 — 첫 카드 7분(≤30) · 답 1/2 · 50% · 답 뒤 회복 1/1');
  });
  test('nothing asked yet → «?» · a late ask is counted', () => {
    expect(whyLoopKpiLine(whyLoopKpis([], POLICY), POLICY)).toBe('왜? 루프 — 첫 카드 ?(≤30) · 답 0/0 · 답 뒤 회복 0/1');
    const cards = [card({ askedAt: '2026-12-02T13:10:00Z', incident: '2026-12-02T12:32:00Z' })];
    const k = whyLoopKpis(cards, POLICY);
    expect(k.firstWhyMin).toBe(38);
    expect(k.lateAsks).toBe(1);
    expect(whyLoopKpiLine(k, POLICY)).toBe('왜? 루프 — 첫 카드 38분(≤30) · 답 0/1 · 0% · 답 뒤 회복 0/1 · 30분+ 지연 1');
  });
  test('the upstream draft shape', () => {
    const d = upstreamDraft('hot-file churn', 3, ['2026-12-02T11:02:00Z', '2026-12-02T12:02:00Z', '2026-12-02T12:32:00Z'], POLICY);
    expect(d.ready).toBe(true);
    expect(d.body.split('\n')[0]).toBe('상류 구조 칸 초안 — 같은 원인 «hot-file churn» 3회 반복 (kpi-drop 11:02 · 12:02 · 12:32Z)');
    expect(upstreamDraft('hot-file churn', 2, ['2026-12-02T11:02:00Z', '2026-12-02T12:02:00Z'], POLICY).ready).toBe(false);
  });
});

describe('the live default ports — shape only (no store in the unit run)', () => {
  test('kpiWhyMail wraps the given port untouched', () => {
    const seen: string[] = [];
    const port = kpiWhyMail((input) => { seen.push(input.to); return { id: 1 }; });
    port({ from: 'THROUGHPUT', key: 'k', to: 'OP', body: 'b' });
    expect(seen).toEqual(['OP']);
  });
});
