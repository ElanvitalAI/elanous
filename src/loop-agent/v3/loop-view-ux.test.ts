// ELAN-VIEW-UX-1209 (대표 12-09 11:4x «엘란을 디스플레이하는 스타일이 너무 맘에 안 든다 · 소통하는 창구도 너무 작다»).
// Sim (proof universe: sim): a COS fixture with ten repeated deferred fires of one trigger in one 30-minute window, mail both ways,
// a 대표 crown directive, a question, an answer in the answer shape and a line COS starts itself — rendered as the tab draws it.
// The frame below is the literal snapshot (Figma «Elan view 12-09» · 개선안 frame 38:2). Expected strings are literals.
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { foldHistory, historyEntries, initialHistoryScroll, topBlocker, type HistoryDump } from './loop-history.js';
import { historyFrame, kpiChips, SPLIT_MIN } from '../../tui/widgets/scenes/loop-agent-view.js';
import { loadLoopViewPolicy } from './loop-view.js';
import { colorizeLoopView, loopViewSession } from './loop-view-cli.js';
import type { LoopViewSnapshot } from './loop-view.js';
import type { ThreadRow } from './loop-tab-talk.js';

const COS_AT = '2026-12-09T02:41:00.000Z'; // 11:41 KST
const t = (hhmm: string): string => `2026-12-09T${String(Number(hhmm.slice(0, 2)) - 9).padStart(2, '0')}:${hhmm.slice(3)}:00.000Z`;

const cosDump = (): HistoryDump => ({
  at: COS_AT,
  timeline: [
    ...Array.from({ length: 10 }, (_, k) => {
      const m = 30 + k; // 11:30 … 11:39
      return { at: t(`11:${m}`), source: 'fire' as const, status: 'deferred', what: `trigger cos-capacity 창 11:${m - 5}–11:${m} 시도 0`,
        why: `다음 재시도 11:${m + 3}:00 · backoff 180s`, refs: [], rc: null, error: 'deferred: run_concurrency.hq_max=12 reached (live=13, queued=4)' };
    }),
    { at: t('11:33'), source: 'exec' as const, status: 'ok', what: 'run «eln fed kpi --json»', why: 'tick 1281', refs: ['rights-exec/cos/kpi-read'], rc: 0, error: null },
    { at: t('11:34'), source: 'case' as const, status: 'decide', what: '초록 6/h 미달 → BRD 소집', why: '병목 = 판 공급', refs: [], rc: null, error: null },
    { at: t('11:36'), source: 'journal' as const, status: 'acted', what: 'brief fold/close #343740 #343741', why: '', refs: [], rc: null, error: null },
  ].reverse(),
  inbox: { unread: 1, ledgerUnread: 1, oldestUnreadMin: 10, answered: 0, escalated: 0,
    unreadRows: [{ id: 343753, at: t('11:31'), peer: 'TC', kind: 'decision', body: 'LAND-QUEUE 우선순위 재배치' }],
    sent: [{ id: 343790, at: t('11:38'), peer: 'GUARDIAN', kind: 'request', body: '상한 12→16 요청' }], bus: [] },
  incidents: [],
  lastTick: null,
  blocker: { code: 'ok', line: '' },
  stallSuspect: null,
});

const cosSnap = (): LoopViewSnapshot => ({
  id: 'cos', address: 'COS', name: 'cos', role: '비서실장 — 우편 한 문 · 결정 라우팅 · 조율자 소집', brain: 'terra',
  space: 'OP', spaceDeclared: true, l0: 'OP', level: 'live', levelBy: 'default',
  lastTickAt: COS_AT, ageMin: 1, cadenceMin: 5, staleAfterMin: 15, liveness: 'alive', ticks: 1284,
  kpis: [
    { line: 'green_rate_hourly 6 (목표 ≥10) 위반', ok: false }, { line: 'land_rate_hourly 22 (목표 ≥20) 충족', ok: true },
    { line: 'trigger_fire_ok 0.31 (목표 ≥0.8) 위반', ok: false }, { line: 'unread_crown 0 (목표 =0) 충족', ok: true },
    { line: 'mail_p50_ack 7m (목표 ≤15m) 충족', ok: true },
  ],
  recent: [],
  unread: { count: 4, rows: [{ id: 343753, at: t('11:31'), peer: 'TC', kind: 'decision', body: 'LAND-QUEUE 우선순위 재배치' }] },
  sent: [{ id: 343790, at: t('11:38'), peer: 'GUARDIAN', kind: 'request', body: '상한 12→16 요청' }],
  lessons: { active: 37, candidate: 1, rows: [] }, knowhow: 5, refused: null, watch: [],
});

const cosThread = (): ThreadRow[] => [
  { id: 343700, at: t('11:05'), from: 'OP', to: 'COS', kind: 'request', replyTo: null, body: '착지 50/h · 초록은 시뮬로 닫음', crown: 'C-1209-11' },
  { id: 343795, at: t('11:39'), from: 'CROWN', to: 'COS', kind: 'request', replyTo: null, body: '왜 17분째 안 돌아?' },
  { id: 343796, at: t('11:40'), from: 'COS', to: 'CROWN', kind: 'reply', replyTo: 343795,
    body: '트리거 상한 12 에 밀려 발화가 10회 유예됐다\n근거 KPI 발화 성공 0.31 < 0.8\n근거 원장 run_concurrency.hq_max=12 · live 13\n할 일: GUARDIAN · 11:50 · 상한 12→16 뒤 발화 ok 1건 확인\nref case:cos@1284' },
  { id: 343799, at: t('11:41'), from: 'COS', to: 'OP', kind: 'notice', replyTo: null, body: '⚠ TC #343753 [decision] 기한 넘김 → DSP 로 승계했다\n할 일: DSP · 12:00 · 배정 영수 확인' },
];

const FRAME_140x30: readonly string[] = [
  "● COS · 비서실장 — 우편 한 문 · 결정 라우팅 · 조율자 소집 [● 살아 있음]               │● COS 와 대화 · 말 · 답 · 오간 우편",
  "  두뇌 terra · 다음 틱 4분 뒤 · 우편 미답 4 · 공간 OP · L0 OP · level live            │▲ 고정 · crown C-1209-11 · 착지 50/h · 초록은 시뮬로…",
  "  KPI [✕ green_rate_hourly 6 (목표 ≥10)] [✕ trigger_fire_ok 0.31 (목표 ≥0.8)] [✓ 3]   │  ✉ TC → COS #343753 [decision] · LAND-QUEUE 우선순…",
  "  ⚠ trigger cos-capacity 창 deferred ×10 · 9분째 발화 못 함 · deferred: run_concurren…│  ✉ COS → GUARDIAN #343790 [request] · 상한 12→16 요…",
  "── 최근 활동 · 1–12 / 12 · 따라가는 중 · 자세히 접힘 · ctrl+o ────────────────────────│  나 · 11:39 · #343795",
  "  ▾ 12-09 11:00–11:30 · ✉ 1                                                           │    왜 17분째 안 돌아?",
  "  ✉ 11:05 ← OP #343700 (답 기다림): 착지 50/h · 초록은 시뮬로 닫음                    │  COS → 나 · 11:40 · #343796",
  "  ▾ 12-09 11:30–12:00 · ▶ 2 · ◆ 1 · ✉ 5 · ↻ 10                                        │    ▍ 트리거 상한 12 에 밀려 발화가 10회 유예됐다",
  "  ✉ 11:31 ← TC [decision] #343753 (미답): LAND-QUEUE 우선순위 재배치                  │    │ 근거 KPI 발화 성공 0.31 < 0.8",
  "  ▶ 11:33 실행 ok · run «eln fed kpi --json»                                          │    │ 근거 원장 run_concurrency.hq_max=12 · live 13",
  "  ◆ 11:34 판단 decide · 초록 6/h 미달 → BRD 소집                                      │    │ 할 일: GUARDIAN · 11:50 · 상한 12→16 뒤 발화",
  "  ▶ 11:36 행동 acted · brief fold/close #343740 #343741                               │    │ ok 1건 확인",
  "  ✉ 11:38 → GUARDIAN [request] #343790: 상한 12→16 요청                               │    │ ✓ Details folded · ctrl+o",
  "  ↻ 11:30–11:39 발화 deferred ×10 · trigger cos-capacity 창 · deferred: run_concurren…│  COS 가 먼저 → OP · 11:41 · #343799",
  "  ✉ 11:39 ← CROWN #343795: 왜 17분째 안 돌아?                                         │    ▍ ⚠ TC #343753 [decision] 기한 넘김 → DSP 로",
  "  ✉ 11:40 → CROWN #343796: 트리거 상한 12 에 밀려 발화가 10회 유예됐다 근거 KPI 발화… │    ▍ 승계했다",
  "  ✉ 11:41 → OP #343799: ⚠ TC #343753 [decision] 기한 넘김 → DSP 로 승계했다 할 일: DS…│    │ 할 일: DSP · 12:00 · 배정 영수 확인",
  "                                                                                      │",
  "                                                                                      │",
  "                                                                                      │",
  "                                                                                      │",
  "                                                                                      │",
  "                                                                                      │  /status  /why-stuck  /kpi  /retro  /memory",
  "                                                                                      │  /handoff",
  "                                                                                      │╭─ 엘란에게 말하기 ─────────────────────────────────╮",
  "                                                                                      ││ › ▏Enter 보내기 · Shift+Enter 줄바꿈 · Esc 지우기 │",
  "                                                                                      ││                                                   │",
  "                                                                                      ││                                                   │",
  "                                                                                      │╰───────────────────────────────────────────────────╯",
  "주기 5분 · 마지막 틱 1분 전 · 틱 1284 · 교훈 37 │ ↑↓ PgUp/PgDn 스크롤 · ctrl+o 펼치기 · ctrl+←→ 분할 · Enter 보내기 · Esc 지우기(빈 줄이면…"
];

const SEOUL = 'Asia/Seoul';
const entries = () => historyEntries(cosDump(), 'COS', cosThread(), SEOUL);
const talk = { thread: cosThread(), draft: '', note: null };

describe('ELAN-VIEW-UX-1209 · the COS tab', () => {
  test('snapshot 140×30: header card · KPI chips · one blocker line · folded windows · talk panel ≥ 35 % · status bar', () => {
    const f = historyFrame(cosSnap(), 140, 30, { entries: entries(), scroll: initialHistoryScroll, scale: null }, talk);
    expect(f.lines).toEqual([...FRAME_140x30]);
    // the talk panel's share: everything right of the column bar
    const bar = f.lines[0]!.indexOf('│');
    expect((140 - bar) / 140).toBeGreaterThanOrEqual(SPLIT_MIN);
  });

  test('ten repeated deferred fires of one trigger in one window → ONE folded row · ctrl+o shows each again', () => {
    const raw = entries().filter(e => e.kind === 'fire');
    expect(raw).toHaveLength(10);
    const folded = foldHistory(entries(), false).filter(e => e.kind === 'fire');
    expect(folded.map(e => e.lines)).toEqual([[
      '↻ 11:30–11:39 발화 deferred ×10 · trigger cos-capacity 창 · deferred: run_concurrency.hq_max=12 reached (live=13, queued=4)']]);
    const open = foldHistory(entries(), true).filter(e => e.kind === 'fire');
    expect(open[0]!.lines).toHaveLength(11);
    expect(open[0]!.lines[1]).toBe('      12-09 11:30 발화 deferred · trigger cos-capacity 창 11:25–11:30 시도 0');
  });

  test('KPI chips: violated first, met folded into «✓ n» · the one line «지금 가장 중요한 것»', () => {
    expect(kpiChips(cosSnap().kpis, 200)).toEqual(['KPI [✕ green_rate_hourly 6 (목표 ≥10)] [✕ trigger_fire_ok 0.31 (목표 ≥0.8)] [✓ 3]']);
    expect(kpiChips(cosSnap().kpis, 50)).toEqual(['KPI [✕ green_rate_hourly 6 (목표 ≥10)]', '    [✕ trigger_fire_ok 0.31 (목표 ≥0.8)] [✓ 3]']);
    expect(topBlocker(entries(), cosSnap().kpis)).toBe('⚠ trigger cos-capacity 창 deferred ×10 · 9분째 발화 못 함 · deferred: run_concurrency.hq_max=12 reached (live=13, queued=4)');
    // a stall mark outranks a waiting trigger · no fact and no violated KPI = nothing pressing
    expect(topBlocker(historyEntries({ ...cosDump(), blocker: { code: 'stalled', line: 'no tick for 40m' } }, 'COS', null, SEOUL), [])).toBe('⏸ 멈춤 · no tick for 40m');
    expect(topBlocker([], [{ line: 'x 1', ok: true }])).toBeNull();
  });

  test('a narrow screen stacks the talk panel under the history (≥ 10 rows) · the crown directive stays pinned', () => {
    const f = historyFrame(cosSnap(), 90, 40, { entries: entries(), scroll: initialHistoryScroll, scale: null }, talk);
    expect(f.lines).toHaveLength(40);
    const at = f.lines.findIndex(l => l.startsWith('● COS 와 대화'));
    expect(40 - at).toBeGreaterThanOrEqual(10);
    expect(f.lines[at + 1]!.startsWith('▲ 고정 · crown C-1209-11 · 착지 50/h')).toBe(true);
    expect(f.lines.some(l => l.includes('╭─ 엘란에게 말하기'))).toBe(true);
  });

  test('terminal texture: chips on a colour · the badge reversed · the conclusion bold (width unchanged)', () => {
    const plain = FRAME_140x30[2]!;
    expect(colorizeLoopView(plain)).toContain('\x1b[41;97m ✕ green_rate_hourly 6 (목표 ≥10) \x1b[0m');
    expect(colorizeLoopView(FRAME_140x30[0]!)).toContain('\x1b[7;32m ● 살아 있음 \x1b[0m');
    expect(colorizeLoopView(FRAME_140x30[7]!)).toContain('\x1b[1m▍ 트리거 상한 12 에 밀려 발화가 10회 유예됐다\x1b[22m');
    expect(Bun.stringWidth(colorizeLoopView(plain))).toBe(Bun.stringWidth(plain));
  });
});

describe('session keys: ctrl+o · ctrl+←/→ · Shift+Enter', () => {
  const state = mkdtempSync(join(tmpdir(), 'loop-view-ux-'));
  afterAll(() => rmSync(state, { recursive: true, force: true }));
  test('ctrl+o unfolds the detail · ctrl+← widens the talk panel · Shift+Enter is a new row (not a send)', async () => {
    const said: string[] = [];
    const session = loopViewSession({ target: 'cos', cardsRoot: resolve(import.meta.dir, '../../../graphs/loop-agents'), stateRoot: state, policy: loadLoopViewPolicy(), mail: null,
      talk: { thread: () => cosThread(), speak: async (text) => { said.push(text); return { ok: true, line: '→ #1 COS 에 보냄' }; } },
      history: { load: async () => cosDump(), timeZone: SEOUL } });
    session.refresh();
    await session.historyReady();
    const bar = (lines: string[]): number => lines[0]!.indexOf('│');
    const before = session.frame(140, 30);
    expect(before.some(l => l.includes('자세히 접힘 · ctrl+o'))).toBe(true);
    expect(session.key('\u000f')).toBe(false);
    const open = session.frame(140, 30);
    expect(open.some(l => l.includes('자세히 펼침'))).toBe(true);
    expect(session.key('\u001b[1;5D')).toBe(false);
    expect(bar(session.frame(140, 30))).toBeLessThan(bar(open));
    for (const k of ['왜', '\u001b[13;2u', '안 돌아?']) expect(session.key(k)).toBe(false);
    expect(session.talk()!.draft).toBe('왜\n안 돌아?');
    expect(said).toEqual([]);
    session.key('\r');
    await session.settled();
    expect(said).toEqual(['왜\n안 돌아?']);
  });
});
