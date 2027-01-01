// kit/liaison unit — the pure readers over the REAL graphs/policies/liaison-map.yaml (expectations are literals · rule 11).
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fanoutLines, gapLine, LIAISON_MAP_PATH, lintLiaisonMap, mainAddress, parseHostId, parseLiaisonMap, readLoopAgentFacts, rerouteWait, situationLine, subscribedIncidentIn, type Situation } from './index.js';

const map = parseLiaisonMap(readFileSync(LIAISON_MAP_PATH, 'utf8')).map!;
const aliases = { forwards: new Map([['HAND-STEWARD', 'DSP'], ['STEWARD-MAIL', 'COS']]), voices: new Map<string, string>() };

test('the map parses with no structural error', () => {
  expect(parseLiaisonMap(readFileSync(LIAISON_MAP_PATH, 'utf8')).errors).toEqual([]);
});

test('declared supervisor KPIs are linked and an unlinked KPI is detected', () => {
  const agents = readLoopAgentFacts();
  const lint = (loopAgents: typeof agents) => lintLiaisonMap({ map, targetKeys: [], orgSeats: [], deadOrForwarded: new Map(), loopAgents }).filter(x => x.code === 'kpi-orphan');
  expect(lint(agents)).toEqual([]);
  const cos = agents.find(a => a.address === 'COS')!;
  expect(cos).toBeDefined();
  const withOrphan = agents.map(a => a === cos ? { ...a, kpis: { ...a.kpis, synthetic_orphan: 'at_most' as const } } : a);
  expect(lint(withOrphan).some(x => x.message.includes('synthetic_orphan'))).toBe(true);
});

test('aliases resolve to the main address · answerable=false climbs up', () => {
  expect(mainAddress(map, 'dsp', aliases)).toBe('DSP');
  expect(rerouteWait(map, 'HAND-STEWARD', aliases)).toBeNull();
  expect(rerouteWait(map, 'LAND-STEWARD', { ...aliases, forwards: new Map([...aliases.forwards, ['LAND-STEWARD', 'TRAIN-MANAGER']]) })).toBeNull(); // absorbed 12-01: TRAIN-MANAGER answers
  expect(rerouteWait(map, 'CLAUDE-OP', aliases)?.to).toBe('OP');
});

test('land-stall fans out to the R&R 착지 C·I ⊕ also (six · R = the A since the land steward was absorbed), never back to the owner', () => {
  const lines = fanoutLines(map, { key: 'land-stall', state: 'opened', owner: 'TRAIN-MANAGER', detail: 'x', since: '2026-11-30T10:00:00.000Z' });
  expect(lines.map(l => l.to)).toEqual(['GUARDIAN', 'REVIEW-LOOP', 'RELEASE-ROCKET', 'DSP', 'BRD', 'OP']);
  expect(lines[0]!.key).toBe('liaison:land-stall:2026-11-30T10:00:00.000Z:opened:GUARDIAN');
  expect(fanoutLines(map, { key: 'unknown-kind:1', state: 'opened', owner: 'OP', detail: 'x', since: 's' })).toEqual([]);
});

test('a subscriber recognizes its incident in a mail · a non-subscriber does not', () => {
  expect(subscribedIncidentIn(map, 'DSP', '질문 incident:land-stall 언제 풀림?')).toBe('land-stall');
  expect(subscribedIncidentIn(map, 'HAND-STEWARD', '[사건 land-stall · P0] 확인', aliases)).toBe('land-stall');
  expect(subscribedIncidentIn(map, 'MK', 'incident:land-stall')).toBeNull();
});

test('host:id only for registered hosts', () => {
  const hosts = ['hosta', 'hostb'];
  expect(parseHostId(hosts, 'hostb:3440')).toEqual({ host: 'hostb', id: 3440 });
  expect(parseHostId(hosts, 'zzz:1')).toBeNull();
  expect(parseHostId(hosts, '3440')).toBeNull();
});

test('situation line and weakest stage', () => {
  const s: Situation = { at: '2026-11-30T10:41:00.000Z', landsPerH: 2, greensPerH: 1, targets: { lands_per_hour: 20, greens_per_hour: 10 }, slots: 2, readyPrs: 3, idleHands: 4,
    blockedHands: 3, blockedBy: { '✋TC': 2, '대기BRD': 1 }, readyCells: 0, awaitingPregate: 1, judgeWaitMin: 12, openIncidents: 1 };
  expect(situationLine(s)).toBe('상황 10:41Z · 착지 2/20h · 초록 1/10h · 슬롯 2 · ready PR 3 · 리뷰 대기 ? · 리뷰 슬롯 ? · 쉬는 손 4 · 막힌 손 3(✋TC 2·대기BRD 1) · 준비 칸 0 · 열린 사건 1');
  expect(gapLine(map, s)).toBe('가장 모자란 단계 = 공급 → 주인 BRD · ready_cells 0 (기준 ≥ 20)');
  expect(gapLine(map, { ...s, readyCells: 40, idleHands: 0, blockedHands: 0, awaitingPregate: 0, greensPerH: 10, landsPerH: 20 })).toBe('가장 모자란 단계 = 없음(전 단계 기준 충족)');
});

test('review backlog is considered alongside satisfied stages', () => {
  const s: Situation = { at: '2026-11-30T10:41:00Z', landsPerH: 20, greensPerH: 10, targets: { lands_per_hour: 20, greens_per_hour: 10 }, slots: 2, readyPrs: 0, idleHands: 0, blockedHands: 0, blockedBy: {}, readyCells: 30, awaitingPregate: 0, judgeWaitMin: 0, openIncidents: 0, reviewWaiting: 5, reviewSlots: 2 };
  expect(gapLine(map, s)).toBe('가장 모자란 단계 = 리뷰 → 리뷰 루프 · 대기 5');
  expect(situationLine(s)).toContain('리뷰 대기 5 · 리뷰 슬롯 2');
});

test('fleet child liaison loading preserves HQ-only KPI references instead of reading them', () => {
  const before = process.env.ELANOUS_HARNESS_ENTRANCE;
  process.env.ELANOUS_HARNESS_ENTRANCE = 'fleet-child-harness';
  try {
    const parsed = parseLiaisonMap(readFileSync(LIAISON_MAP_PATH, 'utf8'));
    expect(parsed.errors).toEqual([]);
    expect(parsed.map?.kpiTree.stages.find(stage => stage.stage === 'open_prs_decrease_per_h')?.want).toEqual({ at_least: 'director-catch.yaml#open_prs_decrease_per_h' });
  } finally {
    if (before === undefined) delete process.env.ELANOUS_HARNESS_ENTRANCE;
    else process.env.ELANOUS_HARNESS_ENTRANCE = before;
  }
});
