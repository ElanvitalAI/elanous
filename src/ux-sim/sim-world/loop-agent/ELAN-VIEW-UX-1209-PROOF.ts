import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { emptyAgentState, fileAgentMemory } from '../../../loop-agent/memory.js';
import { foldHistory, historyEntries, initialHistoryScroll, topBlocker, type HistoryDump } from '../../../loop-agent/v3/loop-history.js';
import { threadRows, type ThreadRow } from '../../../loop-agent/v3/loop-tab-talk.js';
import { colorizeLoopView, loopViewSession } from '../../../loop-agent/v3/loop-view-cli.js';
import { loadLoopViewPolicy, storeMailPort, type LoopViewSnapshot } from '../../../loop-agent/v3/loop-view.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { historyFrame, kpiChips, SPLIT_MIN } from '../../../tui/widgets/scenes/loop-agent-view.js';
import type { SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const SEOUL = 'Asia/Seoul';
const COS_AT = '2026-12-09T02:41:00.000Z'; // 11:41 KST
const t = (hhmm: string): string => `2026-12-09T${String(Number(hhmm.slice(0, 2)) - 9).padStart(2, '0')}:${hhmm.slice(3)}:00.000Z`;

const cosDump = (): HistoryDump => ({
  at: COS_AT,
  timeline: [
    ...Array.from({ length: 10 }, (_, k) => {
      const m = 30 + k; // 11:30 … 11:39
      return {
        at: t(`11:${m}`),
        source: 'fire' as const,
        status: 'deferred',
        what: `trigger cos-capacity 창 11:${m - 5}–11:${m} 시도 0`,
        why: `다음 재시도 11:${m + 3}:00 · backoff 180s`,
        refs: [],
        rc: null,
        error: 'deferred: run_concurrency.hq_max=12 reached (live=13, queued=4)',
      };
    }),
    { at: t('11:33'), source: 'exec' as const, status: 'ok', what: 'run «eln fed kpi --json»', why: 'tick 1281', refs: ['rights-exec/cos/kpi-read'], rc: 0, error: null },
    { at: t('11:34'), source: 'case' as const, status: 'decide', what: '초록 6/h 미달 → BRD 소집', why: '병목 = 판 공급', refs: [], rc: null, error: null },
    { at: t('11:36'), source: 'journal' as const, status: 'acted', what: 'brief fold/close #343740 #343741', why: '', refs: [], rc: null, error: null },
  ].reverse(),
  inbox: {
    unread: 1,
    ledgerUnread: 1,
    oldestUnreadMin: 10,
    answered: 0,
    escalated: 0,
    unreadRows: [{ id: 343753, at: t('11:31'), peer: 'TC', kind: 'decision', body: 'LAND-QUEUE 우선순위 재배치' }],
    sent: [{ id: 343790, at: t('11:38'), peer: 'GUARDIAN', kind: 'request', body: '상한 12→16 요청' }],
    bus: [],
  },
  incidents: [],
  lastTick: null,
  blocker: { code: 'ok', line: '' },
  stallSuspect: null,
});

const cosSnap = (): LoopViewSnapshot => ({
  id: 'cos',
  address: 'COS',
  name: 'cos',
  role: '비서실장 — 우편 한 문 · 결정 라우팅 · 조율자 소집',
  brain: 'terra',
  space: 'OP',
  spaceDeclared: true,
  l0: 'OP',
  level: 'live',
  levelBy: 'default',
  lastTickAt: COS_AT,
  ageMin: 1,
  cadenceMin: 5,
  staleAfterMin: 15,
  liveness: 'alive',
  ticks: 1284,
  kpis: [
    { line: 'green_rate_hourly 6 (목표 ≥10) 위반', ok: false },
    { line: 'land_rate_hourly 22 (목표 ≥20) 충족', ok: true },
    { line: 'trigger_fire_ok 0.31 (목표 ≥0.8) 위반', ok: false },
    { line: 'unread_crown 0 (목표 =0) 충족', ok: true },
    { line: 'mail_p50_ack 7m (목표 ≤15m) 충족', ok: true },
  ],
  recent: [],
  unread: { count: 4, rows: [{ id: 343753, at: t('11:31'), peer: 'TC', kind: 'decision', body: 'LAND-QUEUE 우선순위 재배치' }] },
  sent: [{ id: 343790, at: t('11:38'), peer: 'GUARDIAN', kind: 'request', body: '상한 12→16 요청' }],
  lessons: { active: 37, candidate: 1, rows: [] },
  knowhow: 5,
  refused: null,
  watch: [],
});

const cosThread = (): ThreadRow[] => [
  { id: 343700, at: t('11:05'), from: 'OP', to: 'COS', kind: 'request', replyTo: null, body: '착지 50/h · 초록은 시뮬로 닫음', crown: 'C-1209-11' },
  { id: 343795, at: t('11:39'), from: 'CROWN', to: 'COS', kind: 'request', replyTo: null, body: '왜 17분째 안 돌아?' },
  {
    id: 343796,
    at: t('11:40'),
    from: 'COS',
    to: 'CROWN',
    kind: 'reply',
    replyTo: 343795,
    body: '트리거 상한 12 에 밀려 발화가 10회 유예됐다\n근거 KPI 발화 성공 0.31 < 0.8\n근거 원장 run_concurrency.hq_max=12 · live 13\n할 일: GUARDIAN · 11:50 · 상한 12→16 뒤 발화 ok 1건 확인\nref case:cos@1284',
  },
  { id: 343799, at: t('11:41'), from: 'COS', to: 'OP', kind: 'notice', replyTo: null, body: '⚠ TC #343753 [decision] 기한 넘김 → DSP 로 승계했다\n할 일: DSP · 12:00 · 배정 영수 확인' },
];

// Literal 140x30 snapshot from Figma («Elan view 12-09» · 개선안 frame 38:2).
const FRAME_140x30: readonly string[] = [
  '● COS · 비서실장 — 우편 한 문 · 결정 라우팅 · 조율자 소집 [● 살아 있음]               │● COS 와 대화 · 말 · 답 · 오간 우편',
  '  두뇌 terra · 다음 틱 4분 뒤 · 우편 미답 4 · 공간 OP · L0 OP · level live            │▲ 고정 · crown C-1209-11 · 착지 50/h · 초록은 시뮬로…',
  '  KPI [✕ green_rate_hourly 6 (목표 ≥10)] [✕ trigger_fire_ok 0.31 (목표 ≥0.8)] [✓ 3]   │  ✉ TC → COS #343753 [decision] · LAND-QUEUE 우선순…',
  '  ⚠ trigger cos-capacity 창 deferred ×10 · 9분째 발화 못 함 · deferred: run_concurren…│  ✉ COS → GUARDIAN #343790 [request] · 상한 12→16 요…',
  '── 최근 활동 · 1–12 / 12 · 따라가는 중 · 자세히 접힘 · ctrl+o ────────────────────────│  나 · 11:39 · #343795',
  '  ▾ 12-09 11:00–11:30 · ✉ 1                                                           │    왜 17분째 안 돌아?',
  '  ✉ 11:05 ← OP #343700 (답 기다림): 착지 50/h · 초록은 시뮬로 닫음                    │  COS → 나 · 11:40 · #343796',
  '  ▾ 12-09 11:30–12:00 · ▶ 2 · ◆ 1 · ✉ 5 · ↻ 10                                        │    ▍ 트리거 상한 12 에 밀려 발화가 10회 유예됐다',
  '  ✉ 11:31 ← TC [decision] #343753 (미답): LAND-QUEUE 우선순위 재배치                  │    │ 근거 KPI 발화 성공 0.31 < 0.8',
  '  ▶ 11:33 실행 ok · run «eln fed kpi --json»                                          │    │ 근거 원장 run_concurrency.hq_max=12 · live 13',
  '  ◆ 11:34 판단 decide · 초록 6/h 미달 → BRD 소집                                      │    │ 할 일: GUARDIAN · 11:50 · 상한 12→16 뒤 발화',
  '  ▶ 11:36 행동 acted · brief fold/close #343740 #343741                               │    │ ok 1건 확인',
  '  ✉ 11:38 → GUARDIAN [request] #343790: 상한 12→16 요청                               │    │ ✓ Details folded · ctrl+o',
  '  ↻ 11:30–11:39 발화 deferred ×10 · trigger cos-capacity 창 · deferred: run_concurren…│  COS 가 먼저 → OP · 11:41 · #343799',
  '  ✉ 11:39 ← CROWN #343795: 왜 17분째 안 돌아?                                         │    ▍ ⚠ TC #343753 [decision] 기한 넘김 → DSP 로',
  '  ✉ 11:40 → CROWN #343796: 트리거 상한 12 에 밀려 발화가 10회 유예됐다 근거 KPI 발화… │    ▍ 승계했다',
  '  ✉ 11:41 → OP #343799: ⚠ TC #343753 [decision] 기한 넘김 → DSP 로 승계했다 할 일: DS…│    │ 할 일: DSP · 12:00 · 배정 영수 확인',
  '                                                                                      │',
  '                                                                                      │',
  '                                                                                      │',
  '                                                                                      │',
  '                                                                                      │',
  '                                                                                      │  /status  /why-stuck  /kpi  /retro  /memory',
  '                                                                                      │  /handoff',
  '                                                                                      │╭─ 엘란에게 말하기 ─────────────────────────────────╮',
  '                                                                                      ││ › ▏Enter 보내기 · Shift+Enter 줄바꿈 · Esc 지우기 │',
  '                                                                                      ││                                                   │',
  '                                                                                      ││                                                   │',
  '                                                                                      │╰───────────────────────────────────────────────────╯',
  '주기 5분 · 마지막 틱 1분 전 · 틱 1284 · 교훈 37 │ ↑↓ PgUp/PgDn 스크롤 · ctrl+o 펼치기 · ctrl+←→ 분할 · Enter 보내기 · Esc 지우기(빈 줄이면…',
];

function check(cond: boolean, message: string): asserts cond {
  if (!cond) throw new Error(message);
}

function checkEqual<T>(actual: T, expected: T, label: string): void {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${label} mismatch:\nactual:   ${a}\nexpected: ${b}`);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-VIEW-UX-1209-PROOF',
  title: 'Real loop overview, folded COS history, and narrow-screen stacking',
  async run(ctx) {
    const stateRoot = join(ctx.universeRoot, 'state');
    const msgPath = join(ctx.universeRoot, 'msg.sqlite');
    mkdirSync(stateRoot, { recursive: true });
    fileAgentMemory(stateRoot, 'steward-mail', 'OP').writeState({
      ...emptyAgentState(),
      lastTickAt: COS_AT,
      ticks: 1284,
      lastKpi: 6,
      kpiOk: false,
    });

    const store = openMsgStore(msgPath);
    try {
      const mCrown = store.post({ from: 'OP', to: 'COS', kind: 'request', body: '착지 50/h · 초록은 시뮬로 닫음', crownDirective: 'C-1209-11' });
      store.post({ from: 'TC', to: 'COS', kind: 'decision', body: 'LAND-QUEUE 우선순위 재배치' });
      store.post({ from: 'COS', to: 'GUARDIAN', kind: 'request', body: '상한 12→16 요청' });
      const mAsk = store.post({ from: 'CROWN', to: 'COS', kind: 'request', body: '왜 17분째 안 돌아?' });
      store.post({
        from: 'COS',
        to: 'CROWN',
        kind: 'reply',
        replyTo: mAsk.id,
        body: '트리거 상한 12 에 밀려 발화가 10회 유예됐다\n근거 KPI 발화 성공 0.31 < 0.8\n근거 원장 run_concurrency.hq_max=12 · live 13',
      });
      store.post({ from: 'COS', to: 'OP', kind: 'notice', body: '⚠ TC [decision] 기한 넘김 → DSP 로 승계했다' });
      const liveThread = threadRows(store, ['COS', 'STEWARD-MAIL'], 20);
      check(Array.isArray(liveThread) && liveThread.some(r => r.id === mCrown.id && r.crown === 'C-1209-11'), 'fake msg store thread missing crown directive');

      const session = loopViewSession({
        target: 'cos',
        cardsRoot: resolve(REPO_ROOT, 'graphs', 'loop-agents'),
        stateRoot,
        policy: loadLoopViewPolicy(resolve(REPO_ROOT, 'graphs', 'policies', 'loop-view.yaml')),
        mail: storeMailPort(store),
        msgPath,
        now: () => new Date(COS_AT),
        talk: {
          thread: () => cosThread(),
          speak: async () => ({ ok: true, line: '→ #1 COS 에 보냄' }),
        },
        history: { load: async () => cosDump(), timeZone: SEOUL },
      });
      session.refresh();
      await session.historyReady();
      check(session.error() === null, `loopViewSession error: ${session.error()}`);
      const snap = session.snapshot();
      if (!snap || snap.address !== 'COS' || snap.liveness !== 'alive' || snap.ticks !== 1284) {
        throw new Error('loopViewSession snapshot did not load COS live state');
      }

      // 1) Real landed entry point: C1 overview + folded history
      const overview = session.frame(140, 30);
      check(overview[0]!.startsWith('● COS · '), `real session header[0] unexpected: ${overview[0]}`);
      check(overview[1]!.includes('두뇌 ') && overview[1]!.includes('우편 미답 3') && overview[1]!.includes('공간 OP · L0 OP'), `real session header[1] unexpected: ${overview[1]}`);
      check(overview.some(l => l.includes('KPI [')), 'real session missing KPI chip row');
      check(overview.some(l => l.includes('⚠ trigger cos-capacity 창 deferred ×10 · 9분째 발화 못 함')), 'real session missing topBlocker line');
      check(overview.some(l => l.includes('자세히 접힘 · ctrl+o')), 'real session missing folded ctrl+o marker');
      const wide = session.frame(140, 48);
      check(wide.some(l => l.includes('▾ 12-09 11:00–11:30 · ✉ 1')), 'real session missing first 30m window');
      check(wide.some(l => l.includes('▾ 12-09 11:30–12:00 · ▶ 2 · ◆ 1 · ✉ 5 · ↻ 10')), 'real session missing second 30m window tallies');
      check(wide.some(l => l.includes('↻ 11:30–11:39 발화 deferred ×10 · trigger cos-capacity 창')), 'real session missing single folded deferred fire row');
      ctx.recorder.event('c1-overview', { address: snap.address, unread: snap.unread?.count ?? null, ticks: snap.ticks });

      // 2) Real landed entry point: Ctrl+O unfolds all 10 deferred fire lines + detail lines
      check(session.key('\u000f') === false, 'ctrl+o should not quit session');
      const open30 = session.frame(140, 30);
      check(open30.some(l => l.includes('자세히 펼침')), 'ctrl+o did not flip header to 자세히 펼침');
      const openTall = session.frame(140, 60);
      for (let k = 0; k < 10; k++) {
        const m = 30 + k;
        check(openTall.some(l => l.includes(`12-09 11:${m} 발화 deferred · trigger cos-capacity 창`)), `ctrl+o missing unfolded fire line 11:${m}`);
      }
      check(openTall.some(l => l.includes('근거 tick 1281')), 'ctrl+o missing 근거 tick 1281 detail line');
      check(openTall.some(l => l.includes('근거 병목 = 판 공급')), 'ctrl+o missing 근거 병목 detail line');
      check(openTall.some(l => l.includes('ref rights-exec/cos/kpi-read')), 'ctrl+o missing ref detail line');
      ctx.recorder.event('ctrl-o-unfold', { unfoldedLines: openTall.length });

      // 3) Real landed entry point: E1 narrow screen (< 110 cols) stacks talk panel with >= 10 rows
      const narrowSession = session.frame(90, 40);
      check(narrowSession.length === 40, `narrow session expected 40 lines, got ${narrowSession.length}`);
      const talkRowSession = narrowSession.findIndex(l => l.startsWith('● COS 와 대화'));
      check(talkRowSession >= 0 && 40 - talkRowSession >= 10, `narrow session talk rows < 10 (at=${talkRowSession})`);
      check(narrowSession[talkRowSession + 1]!.startsWith('▲ 고정 · crown C-1209-11 · 착지 50/h'), 'narrow session missing pinned crown directive');
      check(narrowSession.some(l => l.includes('╭─ 엘란에게 말하기')), 'narrow session missing talk input box');
      ctx.recorder.event('e1-narrow-stack', { talkRowSession, remainingRows: 40 - talkRowSession });

      // 4) C1 pure checks + U1 140x30 literal Figma snapshot + terminal texture
      const dump = cosDump();
      const entries = historyEntries(dump, 'COS', cosThread(), SEOUL);
      checkEqual(entries.filter(e => e.kind === 'fire').length, 10, 'raw deferred fire count');
      const foldedFire = foldHistory(entries, false).filter(e => e.kind === 'fire');
      checkEqual(foldedFire.map(e => e.lines), [[
        '↻ 11:30–11:39 발화 deferred ×10 · trigger cos-capacity 창 · deferred: run_concurrency.hq_max=12 reached (live=13, queued=4)',
      ]], 'folded fire row');
      const unfoldedFire = foldHistory(entries, true).filter(e => e.kind === 'fire');
      checkEqual(unfoldedFire[0]!.lines.length, 11, 'unfolded fire line count');
      checkEqual(unfoldedFire[0]!.lines[1], '      12-09 11:30 발화 deferred · trigger cos-capacity 창 11:25–11:30 시도 0', 'unfolded fire first detail');

      const snapFixture = cosSnap();
      checkEqual(kpiChips(snapFixture.kpis, 200), ['KPI [✕ green_rate_hourly 6 (목표 ≥10)] [✕ trigger_fire_ok 0.31 (목표 ≥0.8)] [✓ 3]'], 'kpiChips wide');
      checkEqual(kpiChips(snapFixture.kpis, 50), ['KPI [✕ green_rate_hourly 6 (목표 ≥10)]', '    [✕ trigger_fire_ok 0.31 (목표 ≥0.8)] [✓ 3]'], 'kpiChips wrapped');
      checkEqual(
        topBlocker(entries, snapFixture.kpis),
        '⚠ trigger cos-capacity 창 deferred ×10 · 9분째 발화 못 함 · deferred: run_concurrency.hq_max=12 reached (live=13, queued=4)',
        'topBlocker folded trigger',
      );
      checkEqual(
        topBlocker(historyEntries({ ...dump, blocker: { code: 'stalled', line: 'no tick for 40m' } }, 'COS', null, SEOUL), []),
        '⏸ 멈춤 · no tick for 40m',
        'topBlocker stalled',
      );
      checkEqual(topBlocker([], [{ line: 'x 1', ok: true }]), null, 'topBlocker clear');

      const talk = { thread: cosThread(), draft: '', note: null };
      const u1Frame = historyFrame(snapFixture, 140, 30, { entries, scroll: initialHistoryScroll, scale: null }, talk);
      checkEqual(u1Frame.lines.length, FRAME_140x30.length, 'U1 140x30 line count');
      for (let row = 0; row < FRAME_140x30.length; row++) {
        checkEqual(u1Frame.lines[row], FRAME_140x30[row], `U1 FRAME_140x30 row ${row}`);
      }
      const bar = u1Frame.lines[0]!.indexOf('│');
      check((140 - bar) / 140 >= SPLIT_MIN, `talk panel ratio below SPLIT_MIN (${(140 - bar) / 140})`);
      check(colorizeLoopView(FRAME_140x30[2]!).includes('\x1b[41;97m ✕ green_rate_hourly 6 (목표 ≥10) \x1b[0m'), 'colorizeLoopView missing red KPI chip');
      check(colorizeLoopView(FRAME_140x30[0]!).includes('\x1b[7;32m ● 살아 있음 \x1b[0m'), 'colorizeLoopView missing reversed liveness badge');
      check(colorizeLoopView(FRAME_140x30[7]!).includes('\x1b[1m▍ 트리거 상한 12 에 밀려 발화가 10회 유예됐다\x1b[22m'), 'colorizeLoopView missing bold conclusion');
      checkEqual(Bun.stringWidth(colorizeLoopView(FRAME_140x30[2]!)), Bun.stringWidth(FRAME_140x30[2]!), 'colorizeLoopView stringWidth');

      const e1Fixture = historyFrame(snapFixture, 90, 40, { entries, scroll: initialHistoryScroll, scale: null }, talk);
      checkEqual(e1Fixture.lines.length, 40, 'E1 fixture line count');
      const talkRowFixture = e1Fixture.lines.findIndex(l => l.startsWith('● COS 와 대화'));
      check(talkRowFixture >= 0 && 40 - talkRowFixture >= 10, `E1 fixture talk rows < 10 (at=${talkRowFixture})`);
      check(e1Fixture.lines[talkRowFixture + 1]!.startsWith('▲ 고정 · crown C-1209-11 · 착지 50/h'), 'E1 fixture missing crown pin');
      ctx.recorder.event('u1-140x30-snapshot', { rows: u1Frame.lines.length, talkRatio: Number(((140 - bar) / 140).toFixed(3)) });

      return {
        ok: false,
        reason: 'baseline-red',
        diff: 'C1 overview, Ctrl+O details, U1 140x30 snapshot, and E1 narrow stacking passed; C2/E2 conversation coverage pending ELAN-VIEW-UX-1209-2.',
      };
    } catch (error) {
      return {
        ok: false,
        reason: 'c1-u1-e1-assertion-failed',
        diff: error instanceof Error ? error.message : String(error),
      };
    } finally {
      try { store.close(); } catch { /* closed */ }
    }
  },
}];
