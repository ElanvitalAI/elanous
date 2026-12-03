// HAND-LLM-ERROR-AUTO-RESUME simulation universe (대표 12-02 14:0x «전체 새너타이징은 누구 책임? 손들 정상화를 왜 책임 안 지고
// 있었고 디텍이 제대로 안 됐나»). Drives the shipped graph body (graphs/triggers/hand-tab-health.yaml), the shipped screen pack
// (graphs/policies/hand-tab-screen.yaml), the shared kind (tab-health-kind.ts) and the real kit/case-ledger on temp roots.
// Scene: 5 remote hands — 3 stopped on «✘ Could not process the request.», 1 waiting on a gate, 1 with no work — and one
// Claude hand on paid credits. Expected values are literals (rule 11): the screens below are what the 12-02 panes showed.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readCases } from '../kit/case-ledger/index.js';
import { readScreenSignatures, type TabRow } from '../kit/tab-health/index.js';
import { fileAgentMemory } from '../loop-agent/memory.js';
import { tickAgent, type AgentPorts, type TickReport } from '../loop-agent/runtime.js';
import { GRAPH_BODY_TICK, readGraphBody } from '../loop-agent/v3/graph-body.js';
import { createTabHealthBody, subscriptionBrainsOf, TAB_CASE_DOMAIN, type TabHealthDeps } from '../loop-agent/v3/tab-health-kind.js';

const ONE_MINUTE = 60_000; // not-policy: unit conversion
// 출처: HAND-LLM-ERROR-AUTO-RESUME — 5-seed sim stability (same shape as hand-tab-heal-steward-sim)
const SEEDS = [11, 22, 33, 44, 55] as const;

const SCREEN_LLM_ERROR = [
  '⚠ capsule-done · 2 failed · 2 msg · 캡슐 완료 2건 · 실패 2건',
  '',
  '✘ Could not process the request.',
  '  ↑ recall input → Enter resend · check /provider · /resume to continue',
  '',
  '────────────────────────────────────────',
  '❯ ',
  'HAND-24 · glm-5.3 · build 261202_0658·dev',
  'Enter send · Esc cancel · Ctrl+Q quit',
].join('\n');
const SCREEN_WAITING = [
  '게이트 재발사 완료 (capsule shell-mx5miqps-3, --pr 41977 단독 인자). 완료 통지',
  '대기로 턴을 닫습니다 — GREEN이면 JUD 판정 요청 우편 후 DSP 보고로 이어갑니다.',
  '완료 통지 대기 중',
  '────────────────────────────────────────',
  '❯ ',
  'HAND-01 · glm-5.3 · build 261202_0813·dev',
].join('\n');
const SCREEN_NO_WORK = [
  '골의 완료선에 닿았습니다 — 일감 0 (막힘 아님 · 재진입은 JUD/DSP 회신·work-pull·미읽음 우편으로).',
  '⟳ nexus 재기동 필요 (nexus 옛 판 080ed6adeb49)',
  '────────────────────────────────────────',
  '❯ ',
  'HAND-13 · glm-5.3-flash · build 261202_0812·dev',
].join('\n');
const SCREEN_CREDITS = [
  '✻ Crunched for 12m 17s · done 12:25 PM',
  '                                                       Now using usage credits',
  '────────────────────────────────────────',
  '❯ ',
  '  ⏵⏵ bypass permissions on (shift+tab to cycle)',
].join('\n');
const SCREEN_WORKING = '⠋ Working… (esc to interrupt)';

interface SimHand { seat: string; pane: 'IDLE' | 'WORKING'; screen: string; unread: number; oldestUnreadMin: number | null }

function makePorts(stateRoot: string, id: string, l0: string, posts: string[]): AgentPorts {
  return { memory: fileAgentMemory(stateRoot, id, l0), post: (k, to) => { posts.push(`${to}:${k}`); return posts.length; }, beat: () => {} };
}

function row(h: SimHand, nowMs: number): TabRow {
  return {
    seat: h.seat, role: 'hand', pane: h.pane, since: new Date(nowMs - 35 * ONE_MINUTE).toISOString(), build: { age: 'current' }, stalled: false, queue: 0,
    lastTurn: { at: new Date(nowMs - 2 * ONE_MINUTE).toISOString(), outcome: h.pane === 'WORKING' ? 'running' : 'did' },
    mail: { unacked: h.unread, oldestAgeMin: h.oldestUnreadMin }, hand: { state: h.pane === 'WORKING' ? 'working' : 'idle', cell: h.seat === 'HAND-01' ? 'CELL-1' : null },
    session: `sess-${h.seat}`, seatStateExists: true, seatRegistered: true, mailWatchConnected: true,
  };
}

function scene(): Map<string, SimHand> {
  const hands = new Map<string, SimHand>();
  for (const seat of ['HAND-21', 'HAND-23', 'HAND-24']) hands.set(seat, { seat, pane: 'IDLE', screen: SCREEN_LLM_ERROR, unread: 0, oldestUnreadMin: null });
  // waiting on a gate with 3 unread mails 40 min old — before the screen classes this read «우편 감시 끊김» and was restarted
  hands.set('HAND-01', { seat: 'HAND-01', pane: 'IDLE', screen: SCREEN_WAITING, unread: 3, oldestUnreadMin: 40 });
  hands.set('HAND-13', { seat: 'HAND-13', pane: 'IDLE', screen: SCREEN_NO_WORK, unread: 0, oldestUnreadMin: null });
  hands.set('HAND-CC-1', { seat: 'HAND-CC-1', pane: 'IDLE', screen: SCREEN_CREDITS, unread: 0, oldestUnreadMin: null });
  return hands;
}

interface World { resumes: string[]; restarts: string[]; wakes: string[]; incidents: string[]; cards: string[]; screensAsked: string[][]; cardBodies?: string[] }

function deps(hands: Map<string, SimHand>, w: World, heals: boolean): TabHealthDeps {
  return {
    rows: now => [...hands.values()].map(h => row(h, now.getTime())),
    screens: seats => { w.screensAsked.push([...seats]); return new Map(seats.map(s => [s, hands.get(s)!.screen] as const)); },
    signatures: () => readScreenSignatures(),
    resume: (seat, text, now) => {
      w.resumes.push(`${Math.round(now.getTime() / ONE_MINUTE) % 1000}:${seat}:${text.slice(0, 12)}`);
      if (heals) { const h = hands.get(seat)!; h.pane = 'WORKING'; h.screen = SCREEN_WORKING; }
      return { ok: true, line: 'delivered' };
    },
    restart: seat => { w.restarts.push(seat); return { ok: true, line: 'restarted' }; },
    wake: seat => { w.wakes.push(seat); return { ok: true, line: 'woke' }; },
    incident: (seat, _detail, _now, opts) => { w.incidents.push(`${opts?.owner ?? '?'}:${opts?.key ?? seat}`); return { ok: true, line: 'opened', ref: `incident:${opts?.key ?? seat}` }; },
    card: (key, to, body) => { const fresh = !w.cards.includes(`${to}:${key}`); if (fresh) { w.cards.push(`${to}:${key}`); w.cardBodies?.push(body); } return { ok: true, line: fresh ? 'sent' : 'dup' }; },
    subscriptionBrains: () => ['agy', 'claude', 'grok', 'openai-codex'],
  };
}

describe('HAND-LLM-ERROR-AUTO-RESUME simulation universe', () => {
  test('5 remote hands with 3 on «Could not process» → 3 resumes in ONE tick · credits hand 0 actions (one OP card) · waiting / no-work untouched · KPI 0 after', async () => {
    const gb = readGraphBody('hand-tab-health');
    expect(gb.card.address).toBe('RUN-DOCTOR');
    for (const seed of SEEDS) {
      const root = mkdtempSync(join(tmpdir(), `tab-llm-${seed}-`));
      try {
        const T0 = Date.parse('2026-12-02T05:00:00Z') + seed * ONE_MINUTE;
        const hands = scene();
        const w: World = { resumes: [], restarts: [], wakes: [], incidents: [], cards: [], screensAsked: [] };
        const posts: string[] = [];
        const body = createTabHealthBody({ stateRoot: root, card: gb.card }, deps(hands, w, true));
        const tick = (m: number): Promise<TickReport> => tickAgent(gb.card, body, makePorts(root, gb.card.id, gb.card.supervisor, posts), new Date(T0 + m * ONE_MINUTE), { graph: GRAPH_BODY_TICK, ...(gb.card.policies ? { policies: gb.card.policies } : {}) });

        const r0 = await tick(0);
        expect(w.resumes.map(x => x.split(':')[1]).sort()).toEqual(['HAND-21', 'HAND-23', 'HAND-24']);
        expect(w.resumes.map(x => x.split(':')[2])).toEqual(['직전 요청이 Could', '직전 요청이 Could', '직전 요청이 Could']);
        expect(r0.acted.filter(a => a.includes('HAND-CC-1'))).toEqual([]);
        expect(w.cards).toEqual(['OP:hand-tab-credits:HAND-CC-1']);
        expect(w.restarts).toEqual([]);
        expect(w.wakes).toEqual([]);
        expect(r0.kpi).toBe(0);

        const r5 = await tick(5);
        const r10 = await tick(10);
        const r20 = await tick(20);
        expect(w.resumes).toHaveLength(3);
        expect(w.restarts).toEqual([]);
        expect(w.cards).toEqual(['OP:hand-tab-credits:HAND-CC-1']);
        expect(w.incidents).toEqual([]);
        expect([r5.kpi, r10.kpi, r20.kpi]).toEqual([0, 0, 0]);
        expect([...r5.acted, ...r10.acted, ...r20.acted].filter(a => a.includes('HAND-CC-1'))).toEqual([]);
        const llm = readCases(root, TAB_CASE_DOMAIN).filter(c => c.id.startsWith('llm:'));
        expect(llm.map(c => `${c.id}=${c.state}`).sort()).toEqual(['llm:HAND-21=resolved', 'llm:HAND-23=resolved', 'llm:HAND-24=resolved']);
        // working panes are not read again (a working hand needs no screen)
        expect(w.screensAsked.at(-1)!.sort()).toEqual(['HAND-01', 'HAND-13', 'HAND-CC-1']);
      } finally { rmSync(root, { recursive: true, force: true }); }
    }
  });

  test('resumes that do not hold: 3 in 30 min → ONE provider-switch proposal each → restart ladder · KPI breach 3 ticks running → ONE incident + ONE OP card · no duplicates after', async () => {
    const gb = readGraphBody('hand-tab-health');
    for (const seed of SEEDS) {
      const root = mkdtempSync(join(tmpdir(), `tab-llm-stuck-${seed}-`));
      try {
        const T0 = Date.parse('2026-12-02T06:00:00Z') + seed * ONE_MINUTE;
        const hands = scene();
        const w: World = { resumes: [], restarts: [], wakes: [], incidents: [], cards: [], screensAsked: [] };
        const posts: string[] = [];
        const body = createTabHealthBody({ stateRoot: root, card: gb.card }, deps(hands, w, false));
        const reports: TickReport[] = [];
        for (const m of [0, 5, 10, 15, 20, 25, 30, 35]) reports.push(await tickAgent(gb.card, body, makePorts(root, gb.card.id, gb.card.supervisor, posts), new Date(T0 + m * ONE_MINUTE), { graph: GRAPH_BODY_TICK, ...(gb.card.policies ? { policies: gb.card.policies } : {}) }));

        // resumes at 0 · 5 · 10 (backoff 5) — 3 each, then no more
        expect(w.resumes).toHaveLength(9);
        expect(w.incidents.filter(i => i.includes('hand-llm:')).sort()).toEqual(['RUN-DOCTOR:hand-llm:HAND-21', 'RUN-DOCTOR:hand-llm:HAND-23', 'RUN-DOCTOR:hand-llm:HAND-24']);
        // KPI: the 3 stopped tabs are 15 min old at 15 → breach ticks 15 · 20 · 25 → one incident at 25
        expect(reports.map(r => r.kpi)).toEqual([0, 0, 0, 3, 3, 3, 3, 3]);
        const kpiIncidents = w.incidents.filter(i => i.includes('hand-tab-kpi:'));
        expect(kpiIncidents).toHaveLength(1);
        expect(kpiIncidents[0]!.startsWith('RUN-DOCTOR:')).toBe(true);
        expect(reports[5]!.acted.some(a => a.startsWith('kpi-incident'))).toBe(true);
        expect(reports.slice(0, 5).some(r => r.acted.some(a => a.startsWith('kpi-incident')))).toBe(false);
        expect(w.cards.filter(c => c.startsWith('OP:hand-tab-kpi:'))).toHaveLength(1);
        expect(w.cards.filter(c => c.startsWith('OP:hand-tab-credits:'))).toHaveLength(1);
        // resumes exhausted (switch proposed at 15) → the restart ladder: same-session restart at 20 and 25 (settle 5) · then its incident
        expect(w.restarts.sort()).toEqual(['HAND-21', 'HAND-21', 'HAND-23', 'HAND-23', 'HAND-24', 'HAND-24']);
        expect(reports[3]!.acted.some(a => a.startsWith('restart-resume'))).toBe(false);
        // the credits hand is never touched
        expect(reports.flatMap(r => r.acted).filter(a => a.includes('HAND-CC-1'))).toEqual([]);
      } finally { rmSync(root, { recursive: true, force: true }); }
    }
  });
});

// ACP-PARITY-RESUME-RESET — an ACP (or native) hand whose subscription window is used up. The Next TUI card names the reset
// (AcpLlmError.resetAt via the shared reader). Shipped graph + shipped screen pack; expected values are literals (rule 11).
describe('ACP-PARITY-RESUME-RESET simulation universe', () => {
  const quotaScreen = (resetIso: string, seat: string) => [
    '✘ Could not process the request. (Rate limit exceeded or provider overloaded) · resets ' + resetIso,
    '  ↑ recall input → Enter resend · check /provider · /resume to continue',
    '────────────────────────────────────────',
    '❯ ',
    `${seat} · claude:sonnet · build 261203_0600·dev`,
  ].join('\n');

  test('window reopens in 22 min → no resume before reset + grace, ONE resume after · no restart · no paid route', async () => {
    const gb = readGraphBody('hand-tab-health');
    for (const seed of SEEDS) {
      const root = mkdtempSync(join(tmpdir(), `tab-quota-${seed}-`));
      try {
        const T0 = Date.parse('2026-12-03T06:00:00Z');
        const hands = new Map<string, SimHand>([['HAND-A1', { seat: 'HAND-A1', pane: 'IDLE', screen: quotaScreen('2026-12-03T06:22:00.000Z', 'HAND-A1'), unread: 0, oldestUnreadMin: null }]]);
        const w: World = { resumes: [], restarts: [], wakes: [], incidents: [], cards: [], screensAsked: [] };
        const body = createTabHealthBody({ stateRoot: root, card: gb.card }, deps(hands, w, true));
        const at: number[] = [];
        for (const m of [0, 5, 10, 15, 20, 25, 30]) {
          const before = w.resumes.length;
          await tickAgent(gb.card, body, makePorts(root, gb.card.id, gb.card.supervisor, []), new Date(T0 + (m + seed % 2) * ONE_MINUTE), { graph: GRAPH_BODY_TICK, ...(gb.card.policies ? { policies: gb.card.policies } : {}) });
          if (w.resumes.length > before) at.push(m);
        }
        // reset 06:22 + grace 2 = 06:24 → the tick at 25 (or 26) is the first that may resume
        expect(at).toEqual([25]);
        expect(w.resumes).toHaveLength(1);
        expect(w.restarts).toEqual([]);
        expect(w.incidents).toEqual([]);
        const llm = readCases(root, TAB_CASE_DOMAIN).find(c => c.id === 'llm:HAND-A1')!;
        expect([llm.state, llm.meta.quotaResetAt]).toEqual(['resolved', '2026-12-03T06:22:00.000Z']);
      } finally { rmSync(root, { recursive: true, force: true }); }
    }
  });

  test('window reopens in 3 days → ONE handoff proposal (incident RUN-DOCTOR + OP card naming subscription brains only) · no resume before the 6 h probe', async () => {
    const gb = readGraphBody('hand-tab-health');
    const root = mkdtempSync(join(tmpdir(), 'tab-quota-far-'));
    try {
      const T0 = Date.parse('2026-12-03T06:00:00Z');
      const hands = new Map<string, SimHand>([['HAND-A2', { seat: 'HAND-A2', pane: 'IDLE', screen: quotaScreen('2026-12-06T06:00:00.000Z', 'HAND-A2'), unread: 0, oldestUnreadMin: null }]]);
      const w: World = { resumes: [], restarts: [], wakes: [], incidents: [], cards: [], screensAsked: [], cardBodies: [] };
      const body = createTabHealthBody({ stateRoot: root, card: gb.card }, deps(hands, w, false));
      for (const m of [0, 5, 10, 60, 120]) await tickAgent(gb.card, body, makePorts(root, gb.card.id, gb.card.supervisor, []), new Date(T0 + m * ONE_MINUTE), { graph: GRAPH_BODY_TICK, ...(gb.card.policies ? { policies: gb.card.policies } : {}) });
      expect(w.resumes).toEqual([]);
      expect(w.incidents).toEqual(['RUN-DOCTOR:hand-quota:HAND-A2:2026-12-03T06:00:00.000Z']);
      expect(w.cards.filter(c => c.startsWith('OP:hand-quota:'))).toEqual(['OP:hand-quota:HAND-A2:2026-12-03T06:00:00.000Z']);
      const card = w.cardBodies!.find(b => b.includes('HAND-A2'))!;
      expect(card.includes('재개 2026-12-06T06:00:00.000Z')).toBe(true);
      expect(card.includes('다음 이어가기 2026-12-03T12:00:00.000Z')).toBe(true);
      expect(card.includes('agy, claude, grok, openai-codex')).toBe(true);
      expect(card.includes('유료 종량 API 금지')).toBe(true);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('subscription brains from a mix policy = payers minus the prepaid spill and «mixed»', () => {
    expect(subscriptionBrainsOf({ payers: { terra: 'openai-codex', 'claude-acp': 'claude', agy: 'agy', 'or-glm': 'openrouter', 'hand-tab': 'mixed', grok: 'grok', luna: 'openai-codex' }, pacing: { spillTo: ['openrouter'] } })).toEqual(['agy', 'claude', 'grok', 'openai-codex']);
    expect(subscriptionBrainsOf(null)).toEqual([]);
  });
});
