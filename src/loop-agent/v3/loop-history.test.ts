// LOOP-VIEW-HISTORY (CEO 12-01 18:0x): the loop agent tab = fixed header over one scrolling history (oldest top · newest bottom);
// the window follows new entries until the person scrolls up, then says «새 항목 N». Expected strings are literals.
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { historyEntries, historyKey, historyScaleLine, historyWindow, initialHistoryScroll, type HistoryDump } from './loop-history.js';
import { historyFrame } from '../../tui/widgets/scenes/loop-agent-view.js';
import { loadLoopViewPolicy, type LoopViewSnapshot } from './loop-view.js';
import { loopViewSession } from './loop-view-cli.js';

const UTC = 'UTC';
const AT = '2026-12-01T09:00:00.000Z';
const dump = (extra: Partial<HistoryDump> = {}): HistoryDump => ({
  at: AT,
  // the dump's timeline is newest first — the history turns it oldest first
  timeline: [
    { at: '2026-12-01T08:50:00.000Z', source: 'exec', status: 'rc=1', what: 'run «eln land hold 41000»', why: 'KPI breach', refs: ['case:dsp@1'], rc: 1, error: 'hold refused: no lease\nmore' },
    { at: '2026-12-01T08:40:00.000Z', source: 'case', status: 'decide', what: 'decide land-queue → hold', why: 'queue age 40m > 30m', refs: [], rc: null, error: null },
    { at: '2026-12-01T08:30:00.000Z', source: 'journal', status: 'acted', what: 'nudge TC', why: '', refs: [], rc: null, error: null },
  ],
  inbox: { unread: 1, ledgerUnread: 1, oldestUnreadMin: 5, answered: 0, escalated: 0,
    unreadRows: [{ id: 7, at: '2026-12-01T08:55:00.000Z', peer: 'OP', kind: 'request', body: 'status?' }],
    sent: [{ id: 6, at: '2026-12-01T08:35:00.000Z', peer: 'TC', kind: null, body: 'please land 41000' }], bus: [] },
  incidents: [{ key: 'land-stuck', state: 'open', severity: 'P1', holder: 'DSP', owner: 'DSP', since: '2026-12-01T08:20:00.000Z', detail: 'no land 1h' }],
  lastTick: { at: '2026-12-01T08:58:00.000Z', acted: ['a'], refused: [], failed: [], deferred: [], kpiLine: 'land rate 2/h', kpiOk: false },
  blocker: { code: 'stalled', line: 'no tick for 40m (cadence 10m)' },
  stallSuspect: null,
  ...extra,
});

describe('history entries (the dump collector\'s facts · oldest first)', () => {
  test('literal: incident → journal → mail out → case → exec with why · ref · error first line → mail in → tick → stall mark at the end', () => {
    const lines = historyEntries(dump(), 'DSP', null, UTC).flatMap((e) => e.lines);
    expect(lines).toEqual([
      '12-01 08:20 사건 P1 land-stuck · open · no land 1h',
      '12-01 08:30 행동 acted · nudge TC',
      '12-01 08:35 → TC #6: please land 41000',
      '12-01 08:40 판단 decide · decide land-queue → hold',
      '      근거 queue age 40m > 30m',
      '12-01 08:50 실행 rc=1 · run «eln land hold 41000»',
      '      근거 KPI breach',
      '      ref case:dsp@1',
      '      ✕ hold refused: no lease',
      '12-01 08:55 ← OP [request] #7 (미답): status?',
      '12-01 08:58 틱 · 행동 1 · KPI ✕ land rate 2/h',
      '12-01 09:00 ⏸ 멈춤 · no tick for 40m (cadence 10m)',
    ]);
  });
  test('memo-skipped fire windows have neutral tone', () => {
    const timeline = [{ at: AT, source: 'fire', status: 'memo-skipped', what: 'repeat', why: '', refs: [], rc: null, error: null }] satisfies HistoryDump['timeline'];
    const entries = historyEntries(dump({ timeline }), 'DSP', null, UTC);
    expect(entries.find(entry => entry.lines[0]?.includes('memo-skipped'))?.tone).toBe('plain');
  });

  test('the conversation thread joins by mail id (no double row) · a request without a reply says so', () => {
    const thread = [
      { id: 7, at: '2026-12-01T08:55:00.000Z', from: 'OP', to: 'DSP', kind: 'request', replyTo: null, body: 'status?' },
      { id: 9, at: '2026-12-01T08:59:00.000Z', from: 'DSP', to: 'OP', kind: 'reply', replyTo: 7, body: 'holding 41000' },
    ];
    const lines = historyEntries(dump({ blocker: { code: 'ok', line: '' } }), 'DSP', thread, UTC).flatMap((e) => e.lines);
    expect(lines.filter((l) => l.includes('#7'))).toEqual(['12-01 08:55 ← OP #7: status?']);
    expect(lines.at(-1)).toBe('12-01 08:59 → OP #9: holding 41000');
  });
  test('the stall-suspect row keeps its key while its minutes change (not «new» on every refresh)', () => {
    const key = (line: string) => historyEntries(dump({ blocker: { code: 'ok', line: '' }, stallSuspect: line }), 'DSP', null, UTC).at(-1)!.key;
    expect(key('미답 237분')).toBe(key('미답 238분'));
  });
  test('scale line only when the dump carries one', () => {
    expect(historyScaleLine(dump({ scale: 'capsules 3 · hosts 2 · queue 4m' }))).toBe('스케일: capsules 3 · hosts 2 · queue 4m');
    expect(historyScaleLine(dump())).toBeNull();
  });
});

describe('scroll: follow the end until the person scrolls up', () => {
  const keys = Array.from({ length: 40 }, (_, k) => `e${k}`);
  test('following = the last rows · ↑ leaves the end and remembers what was there · G goes back and follows', () => {
    expect(historyWindow(initialHistoryScroll, 40, 10, keys)).toEqual({ top: 30, fresh: 0 });
    const up = historyKey(initialHistoryScroll, '\u001b[A', 40, 10, keys, true)!;
    expect([up.top, up.follow]).toEqual([29, false]);
    // two new entries arrive while scrolled up: the window stays, «새 항목 2»
    expect(historyWindow(up, 42, 10, [...keys, 'e40', 'e41'])).toEqual({ top: 29, fresh: 2 });
    const back = historyKey(up, 'G', 42, 10, [...keys, 'e40', 'e41'], true)!;
    expect([back.follow, historyWindow(back, 42, 10, [...keys, 'e40', 'e41']).top]).toEqual([true, 32]);
  });
  test('PgUp · g · wheel · scrolling down to the end follows again · letters only scroll a tab without an input line', () => {
    const pg = historyKey(initialHistoryScroll, '\u001b[5~', 40, 10, keys, false)!;
    expect([pg.top, pg.follow]).toEqual([20, false]);
    expect(historyKey(pg, 'g', 40, 10, keys, false)).toBeNull();
    expect(historyKey(pg, 'g', 40, 10, keys, true)!.top).toBe(0);
    expect(historyKey(pg, '\u001b[<65;3;3M\u001b[<65;3;3M', 40, 10, keys, false)!.top).toBe(26);
    const down = historyKey(pg, '\u001b[6~', 40, 10, keys, false)!;
    expect([down.top, down.follow]).toEqual([30, true]);
    expect(historyKey(initialHistoryScroll, 'x', 40, 10, keys, true)).toBeNull();
  });
});

const snap = (): LoopViewSnapshot => ({
  id: 'dsp', address: 'DSP', name: 'dispatcher', space: 'SUP', spaceDeclared: true, l0: 'OP', level: 'live', levelBy: 'default',
  lastTickAt: '2026-12-01T08:58:00.000Z', ageMin: 2, cadenceMin: 10, staleAfterMin: 30, liveness: 'alive', ticks: 12,
  kpis: [{ line: 'land rate 2/h (from: land ledger)', ok: false }], recent: [], unread: { count: 1, rows: [] }, sent: [],
  lessons: { active: 3, candidate: 1, rows: [] }, knowhow: 2, refused: null, watch: [],
});

describe('tab screen at height 24: fixed header · history window · position · «새 항목 N»', () => {
  // 30 journal rows → 30 one-line entries (plus the tick · no stall)
  const many = dump({ blocker: { code: 'ok', line: '' }, incidents: [], inbox: { ...dump().inbox, unreadRows: [], sent: [] },
    timeline: Array.from({ length: 30 }, (_, k) => ({ at: new Date(Date.parse('2026-12-01T08:00:00.000Z') + k * 60_000).toISOString(), source: 'journal' as const, status: 'acted', what: `step ${k}`, why: '', refs: [], rc: null, error: null })).reverse() });
  test('following: header + scale stay, the newest rows show, «따라가는 중»', () => {
    const f = historyFrame(snap(), 100, 24, { entries: historyEntries(many, 'DSP', null, UTC), scroll: initialHistoryScroll, scale: '스케일: capsules 3', letters: true });
    // ELAN-VIEW-UX-1209: header card · KPI chips · the one blocker line · 30-minute windows (a heading each) · one icon row per fact
    expect(f.lines.length).toBe(24);
    expect(f.lines[0]).toBe('● DISPATCH LEAD · dispatcher [● 살아 있음]');
    expect(f.lines[1]).toBe('  두뇌 기본 · 다음 틱 8분 뒤 · 우편 미답 1 · 공간 SUP · L0 OP · level live');
    expect(f.lines[2]).toBe('  KPI [✕ land rate 2/h]');
    expect(f.lines[3]).toBe('  ⚠ KPI 위반 · land rate 2/h');
    expect(f.lines[4]).toBe('  스케일: capsules 3');
    expect(f.lines[5]!.startsWith('── 최근 활동 · 17–33 / 33 · 따라가는 중 · 자세히 접힘 · ctrl+o ─')).toBe(true);
    expect(f.lines[21]).toBe('  ▾ 12-01 08:30–09:00');
    expect(f.lines[22]).toBe('  ⚠ 08:58 틱 · 행동 1 · KPI ✕ land rate 2/h');
    expect(f.lines[23]).toBe('주기 10분 · 마지막 틱 2분 전 · 틱 12 · 교훈 3 │ ↑↓/jk g/G · ctrl+o 펼치기 · q 나가기 · r 새로 읽기');
    expect(f.rows).toBe(17);
  });
  test('scrolled to the top: «1–19 / 31» and the oldest row; a new entry adds «새 항목 1 ↓» without moving the window', () => {
    const entries = historyEntries(many, 'DSP', null, UTC);
    const first = historyFrame(snap(), 100, 24, { entries, scroll: initialHistoryScroll, scale: null, letters: true });
    const top = historyKey(initialHistoryScroll, 'g', first.total, first.rows, first.keys, true)!;
    const f = historyFrame(snap(), 100, 24, { entries, scroll: top, scale: null, letters: true });
    expect(f.lines[4]!.startsWith('── 최근 활동 · 1–18 / 33 · 자세히 접힘 · ctrl+o ─')).toBe(true);
    expect(f.lines[5]).toBe('  ▾ 12-01 08:00–08:30 · ▶ 30');
    expect(f.lines[6]).toBe('  ▶ 08:00 행동 acted · step 0');
    const more = historyEntries({ ...many, timeline: [{ at: '2026-12-01T08:59:00.000Z', source: 'journal', status: 'acted', what: 'step 30', why: '', refs: [], rc: null, error: null }, ...many.timeline] }, 'DSP', null, UTC);
    const g = historyFrame(snap(), 100, 24, { entries: more, scroll: top, scale: null, letters: true });
    expect(g.lines[4]!.startsWith('── 최근 활동 · 1–18 / 34 · 새 항목 1 ↓ ·')).toBe(true);
    expect(g.lines[6]).toBe('  ▶ 08:00 행동 acted · step 0');
  });
});

describe('session: the history comes from the injected dump loader (the `eln loop dump` collector in production)', () => {
  const state = mkdtempSync(join(tmpdir(), 'loop-history-'));
  afterAll(() => rmSync(state, { recursive: true, force: true }));
  test('first frame after the load shows the history; keys scroll it; a reload while scrolled up counts the new entry', async () => {
    let n = 0;
    const loads = [dump({ blocker: { code: 'ok', line: '' } }), dump({ blocker: { code: 'stalled', line: 'no tick for 40m' } })];
    const session = loopViewSession({ target: 'dsp', cardsRoot: resolve(import.meta.dir, '../../../graphs/loop-agents'), stateRoot: state, policy: loadLoopViewPolicy(), mail: null,
      history: { load: async () => loads[Math.min(n++, loads.length - 1)]!, timeZone: UTC } });
    session.refresh();
    await session.historyReady();
    const first = session.frame(100, 14);
    expect(first.some((l) => l.includes('✕ 08:50 실행 rc=1 · run «eln land hold 41000»'))).toBe(true);
    expect(first.find((l) => l.startsWith('── 최근 활동'))).toContain('따라가는 중');
    expect(session.key('\u001b[5~')).toBe(false);
    session.refresh();
    await session.historyReady();
    const after = session.frame(100, 14).find((l) => l.startsWith('── 최근 활동'))!;
    expect(after).toContain('새 항목 1 ↓');
    expect(after).not.toContain('따라가는 중');
    expect(session.key('q')).toBe(true);
  });
  // ELAN-VIEW-UX-1209: the KPI chips fold the DSP card's KPI lines into one or two rows, so at height 20 the whole history fits and
  // PgUp has nowhere to go — the scene above uses height 14. The 12-row screen keeps its own scene: newest rows · follow · scroll ·
  // «새 항목 1 ↓» on a reload while scrolled up (a new window heading is not counted — only its facts).
  test('a 12-row screen: the newest rows follow; scrolled up, a reload counts the new entry without moving the window', async () => {
    let n = 0;
    const loads = [dump({ blocker: { code: 'ok', line: '' } }), dump({ blocker: { code: 'stalled', line: 'no tick for 40m' } })];
    const session = loopViewSession({ target: 'dsp', cardsRoot: resolve(import.meta.dir, '../../../graphs/loop-agents'), stateRoot: state, policy: loadLoopViewPolicy(), mail: null,
      history: { load: async () => loads[Math.min(n++, loads.length - 1)]!, timeZone: UTC } });
    session.refresh();
    await session.historyReady();
    const first = session.frame(100, 12);
    expect(first).toHaveLength(12);
    expect(first.some((l) => l.includes('08:58 틱'))).toBe(true);
    expect(first.find((l) => l.startsWith('── 최근 활동'))).toContain('따라가는 중');
    expect(session.key('\u001b[5~')).toBe(false);
    const scrolled = session.frame(100, 12);
    expect(scrolled.find((l) => l.startsWith('── 최근 활동'))).not.toContain('따라가는 중');
    session.refresh();
    await session.historyReady();
    const after = session.frame(100, 12);
    expect(after.find((l) => l.startsWith('── 최근 활동'))).toContain('새 항목 1 ↓');
    expect(after.filter((l) => /^  \S+ \d\d:\d\d /u.test(l))).toEqual(scrolled.filter((l) => /^  \S+ \d\d:\d\d /u.test(l)));
    expect(session.key('q')).toBe(true);
  });
});

test('tick KPI sign uses the target rather than the reported flag', () => {
  const lastTick = { at: '2026-12-01T08:58:00.000Z', acted: [], refused: [], failed: [], deferred: [], kpiLine: 'lands_per_hour 6 /h (target ≥ 50)', kpiOk: true };
  expect(historyEntries(dump({ lastTick }), 'DSP', null, UTC).find(e => e.kind === 'tick')?.lines[0]).toBe('12-01 08:58 틱 · 행동 0 · KPI ✕ lands_per_hour 6 /h (target ≥ 50)');
});

test('tick KPI boundary and unreadable lines never claim success', () => {
  const base = { at: '2026-12-01T08:58:00.000Z', acted: [], refused: [], failed: [], deferred: [], kpiOk: true };
  const cases = [
    ['lands_per_hour 0 /h (target ≥ 50)', '✕'],
    ['lands_per_hour 50 /h (target ≥ 50)', '✓'],
    ['queue 0 (target ≤ 0)', '✓'],
    ['lands_per_hour unknown /h (target ≥ 50)', '?'],
    ['broken line', '?'],
  ];
  for (const [kpiLine, glyph] of cases) {
    const row = historyEntries(dump({ lastTick: { ...base, kpiLine: kpiLine! } }), 'DSP', null, UTC).find(e => e.kind === 'tick');
    expect(row?.lines[0]).toContain(`KPI ${glyph} ${kpiLine}`);
  }
});
