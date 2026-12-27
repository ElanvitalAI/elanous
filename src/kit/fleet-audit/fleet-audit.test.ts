// kit/fleet-audit — pure judgment with literal expectations (OPS-RULES 11: numbers below are independent literals, not the kit's).
import { expect, test } from 'bun:test';
import { withListed, healPlan, judgeFleet, redStep, emptyAuditMemory, noteRung, summaryLines, ledgerTable, type FleetPolicy, type FleetReading } from './index.js';

const P: FleetPolicy = { windowMin: 60, staleTickMin: 45, staleCadenceX: 2, watchOnlyBreachMin: 120, falseGreenUnactedMin: 3, rungWaitMin: 60, healMaxPerTick: 3, redWatchOnlyMin: 2, redAfterMin: 180,
  partial: 0.5, summaryLinesMax: 6, weights: { outcome: 30, response: 20, proactive: 15, robust: 15, judgment: 10, sustain: 10 } };
const NOW = new Date('2026-11-28T08:00:00Z');
const ago = (m: number) => new Date(NOW.getTime() - m * 60_000).toISOString();
const base = (id: string, o: Partial<FleetReading> = {}): FleetReading => ({ id, l0: 'TC', trigger: null, cadenceMin: 15, level: 'live', tickAt: ago(5), tickError: null, kpiState: 'ok', kpi: 0, breachSince: null,
  acted: 1, failed: 0, refused: 0, topRefusal: null, escalated: false, lessons: 1, ...o });

test('flags: tick-stale · watch-only · false-green · kpi-missing · healthy', () => {
  const v = judgeFleet([
    base('a'), base('stale', { tickAt: ago(46) }), base('watch', { kpiState: 'breach', breachSince: ago(120), acted: 0, refused: 2 }),
    base('acting', { kpiState: 'breach', breachSince: ago(200), acted: 1 }), base('young', { kpiState: 'breach', breachSince: ago(119), acted: 0 }),
    base('err', { tickError: 'boom' }), base('idle', { acted: 0, refused: 3 }), base('none', { kpiState: 'missing' }),
  ], P, NOW);
  expect(v.map(x => [x.id, x.flags])).toEqual([['a', []], ['stale', ['tick-stale', 'false-green']], ['watch', ['watch-only']], ['acting', []], ['young', []],
    ['err', ['false-green']], ['idle', ['false-green']], ['none', ['kpi-missing']]]);
  expect(v.map(x => x.score.total)).toEqual([100, 85, 40, 75, 68, 93, 75, 85]);
});

test('a slow agent is stale only past 2× its own cadence · a level-off agent is never flagged', () => {
  const v = judgeFleet([base('daily', { cadenceMin: 1440, tickAt: ago(600) }), base('daily-dead', { cadenceMin: 1440, tickAt: ago(2881) }),
    base('off', { level: 'off', tickAt: ago(600), kpiState: 'breach', breachSince: ago(600), acted: 0 })], P, NOW);
  expect(v.map(x => [x.id, x.flags])).toEqual([['daily', []], ['daily-dead', ['tick-stale', 'false-green']], ['off', []]]);
});

test('ladder: refire → owner card → ✋, one rung per episode, rung_wait_min apart, cap per tick', () => {
  const m = emptyAuditMemory();
  const v = judgeFleet([base('s', { tickAt: ago(60), trigger: 's-agent' }), base('w', { kpiState: 'breach', breachSince: ago(130), acted: 0 })], P, NOW);
  const s1 = healPlan(v, m, P, NOW);
  expect(s1.map(s => `${s.action}:${s.target}`)).toEqual(['owner-card:w', 'refire:s']);
  for (const s of s1) noteRung(m, s, NOW);
  expect(healPlan(v, m, P, new Date(NOW.getTime() + 59 * 60_000)).map(s => s.action)).toEqual([]);
  expect(healPlan(v, m, P, new Date(NOW.getTime() + 60 * 60_000)).map(s => `${s.action}:${s.target}`)).toEqual(['l0-hand:w', 'owner-card:s']);
  expect(healPlan(v, m, { ...P, healMaxPerTick: 1 }, new Date(NOW.getTime() + 60 * 60_000)).length).toBe(1);
  // the episode ended (healthy again) → the ladder forgets it
  healPlan(judgeFleet([base('s'), base('w')], P, NOW), m, P, NOW);
  expect(Object.keys(m.ladder)).toEqual([]);
});

test('red: ≥2 watch-only for ≥180 min → due once per episode', () => {
  const m = emptyAuditMemory();
  expect(redStep(m, 2, P, NOW)).toEqual({ red: false, due: false, sinceMin: 0 });
  const later = new Date(NOW.getTime() + 180 * 60_000);
  expect(redStep(m, 2, P, later)).toEqual({ red: true, due: true, sinceMin: 180 });
  m.redNotified = m.redSince;
  expect(redStep(m, 3, P, later).due).toBe(false);
  expect(redStep(m, 1, P, later)).toEqual({ red: false, due: false, sinceMin: null });
  expect(m.redSince).toBe(null);
});

test('ledger and summary text', () => {
  const v = judgeFleet([base('a'), base('w', { kpiState: 'breach', breachSince: ago(130), acted: 0, refused: 3, topRefusal: 'open-cell: 권한 밖 ×3' })], P, NOW);
  expect(ledgerTable(v, { a: 90 }, '2026-11-28T08:00:00.000Z').split('\n').slice(4)).toEqual([
    '| a | 5분 | 충족 | 1/0/0 | 1 | 100 ↑10 | unmeasured | 정상 |', '| w | 5분 | 위반 2h10m | 0/0/3 | 1 | 39 · | unmeasured | 보기만 함 |', '']);
  const lines = summaryLines(v, { a: 90 }, { hour: '2026-11-28T08', red: false, redSinceMin: null, ledger: 'L.md', actsLastHour: 'owner-card:w' }, P);
  expect(lines).toEqual([
    'Unknown: 0 agent(s) with unmeasured facts · [감독 감사 08시 UTC] 루프 에이전트 2 · 보기만 함 1 · 거짓 초록 0 · 틱 정지 0 · KPI 없음 0',
    '6축 평균 70 (↓20) · 최저 w 39',
    '보기만 함: w 위반 2h10m («open-cell: 권한 밖 ×3»)',
    '조치(지난 창): owner-card:w', '빨강 아님', '원장: L.md']);
  const withRoom = summaryLines(v, { a: 90 }, { hour: '2026-11-28T08', red: false, redSinceMin: null, ledger: 'L.md', actsLastHour: 'owner-card:w', bodyRoom: 'body room: subagent 0 (below RAM floor ×1)' }, P);
  expect(withRoom.length).toBeLessThanOrEqual(P.summaryLinesMax);
  expect(withRoom).toContain('body room: subagent 0 (below RAM floor ×1)');
  expect(withRoom).toContain('원장: L.md');
  expect(withRoom.some(l => l.startsWith('보기만 함:'))).toBe(true);
});

test('an agent with no v2 card reads tick and KPI from its tick file (listed) · never watch-only on a guessed breach start', () => {
  const empty = base('jb', { tickAt: null, kpiState: 'missing', acted: 0 });
  expect(withListed(empty, { lastTickAt: ago(3), kpiOk: false, kpisRead: 2 })).toMatchObject({ tickAt: ago(3), kpiState: 'breach', breachSince: null });
  expect(withListed(empty, { lastTickAt: null, kpiOk: null, kpisRead: 2 }).kpiState).toBe('unknown');
  expect(withListed(empty, { lastTickAt: null, kpiOk: null, kpisRead: 0 }).kpiState).toBe('missing');
  expect(withListed(base('v2', { kpiState: 'ok' }), { lastTickAt: ago(1), kpiOk: false, kpisRead: 1 }).kpiState).toBe('ok');
  // GUARDIAN-KPI-FROM: shell history without a verdict (guardian state.json kpiOk null) → the tick file's verdict · none → still unknown
  expect(withListed(base('g', { kpiState: 'unknown' }), { lastTickAt: ago(1), kpiOk: false, kpisRead: 1 }).kpiState).toBe('breach');
  expect(withListed(base('g', { kpiState: 'unknown' }), { lastTickAt: ago(1), kpiOk: true, kpisRead: 1 }).kpiState).toBe('ok');
  expect(withListed(base('g', { kpiState: 'unknown' }), { lastTickAt: ago(1), kpiOk: null, kpisRead: 1 }).kpiState).toBe('unknown');
  const [v] = judgeFleet([withListed(empty, { lastTickAt: ago(3), kpiOk: false, kpisRead: 1 })], P, NOW);
  expect(v!.flags).toEqual([]);
});

test('per-ELAN sim pass rate feeds judgment and robust axes; unmeasured stays unmeasured (never 0)', () => {
  const v = judgeFleet([
    base('measured', { simPassRate: { passed: 2, total: 3 } }),
    base('unmeasured'),
  ], P, NOW);
  expect(v[0]!.score.robust).toBe(10);
  expect(v[0]!.score.judgment).toBeCloseTo(20 / 3, 5);
  expect(v[0]!.score.total).toBe(92);
  expect(v[1]!.score.robust).toBe(15);
  expect(v[1]!.score.judgment).toBe(10);
  expect(v[1]!.score.total).toBe(100);
  expect(ledgerTable(v, {}, '2026-11-28T08:00:00.000Z').split('\n').slice(4)).toEqual([
    '| measured | 5분 | 충족 | 1/0/0 | 1 | 92 · | 2/3 | 정상 |',
    '| unmeasured | 5분 | 충족 | 1/0/0 | 1 | 100 · | unmeasured | 정상 |',
    '',
  ]);
});

test('summary puts unknown first', () => {
  const rows = judgeFleet([base('unknown', { kpiState: 'unknown', kpi: null })], P, NOW);
  const lines = summaryLines(rows, {}, { hour: NOW.toISOString(), red: false, redSinceMin: null, ledger: 'ledger', actsLastHour: 'none' }, P);
  expect(lines[0]).toStartWith('Unknown: 1 agent(s) with unmeasured facts · ');
});

test('reassessKpiState flags false-green on world breach and summaryLines puts Unknown first when outcomeJudged', () => {
  const { reassessKpiState } = require('./index.js') as typeof import('./index.js');
  const tm = reassessKpiState(base('train-manager', { kpiState: 'ok', acted: 0 }), { ok: false, breachSince: ago(360) });
  expect(tm.kpiState).toBe('breach');
  expect(tm.controlKpiMismatch).toBe(true);
  const ctrl = reassessKpiState(base('healthy', { kpiState: 'ok', acted: 5, acct: { opProxy: 0, effectRatio: 1, tickRun: 1, overdue: 0, unansweredMail: 0, prescriptionsUnconsumed: 0 } }), { ok: true, breachSince: null });
  expect(ctrl.kpiState).toBe('ok');
  expect(ctrl.controlKpiMismatch).toBeUndefined();
  const { readAcctPolicy } = require('./accountability.js') as typeof import('./accountability.js');
  const PWithAcct: FleetPolicy = { ...P, acct: readAcctPolicy().policy! };
  const v = judgeFleet([tm, ctrl], PWithAcct, NOW);
  expect(v[0]!.flags).toContain('false-green');
  expect(v[0]!.flags).toContain('watch-only');
  expect(v[0]!.health).toBe('sick');
  expect(v[1]!.health).toBe('ok');
  const lines = summaryLines(v, {}, { hour: '2026-12-12T05', red: false, redSinceMin: null, ledger: 'L.md', actsLastHour: 'none' }, PWithAcct);
  expect(lines[0]).toMatch(/^\[감독 감사 05시 UTC\] 모름 1 · 루프 에이전트 2 ·/u);
});

test('healthy world KPI preserves a card breach in the ledger and healing plan, alongside unknown summary counts', () => {
  const { liveWorldKpi } = require('./world-kpi.js') as typeof import('./world-kpi.js');
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = require('node:fs') as typeof import('node:fs');
  const { join } = require('node:path') as typeof import('node:path');
  const { tmpdir } = require('node:os') as typeof import('node:os');
  const root = mkdtempSync(join(tmpdir(), 'audit-card-breach-'));
  try {
    const dir = join(root, 'fed-state/snapshots'); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'situation.json'), JSON.stringify({ landsPerH: 20, targets: { lands_per_hour: 20 } })); // not-policy: fixture for a healthy world KPI
    const card = base('train-manager', { kpiState: 'breach', kpi: 7, breachSince: ago(360), acted: 0 }); // not-policy: fixture for an established card breach
    const checked = liveWorldKpi(card, 'TRAIN-MANAGER', root);
    expect(checked).toMatchObject({ kpiState: 'breach', kpi: card.kpi, breachSince: card.breachSince });
    const { readAcctPolicy } = require('./accountability.js') as typeof import('./accountability.js');
    const policy: FleetPolicy = { ...P, acct: readAcctPolicy().policy! };
    const rows = judgeFleet([checked, base('unknown', { kpiState: 'unknown', kpi: null })], policy, NOW);
    expect(rows[0]!.health).toBe('sick');
    expect(ledgerTable(rows, {}, NOW.toISOString())).toContain('| train-manager | 5분 | 위반 6h');
    expect(healPlan(rows, emptyAuditMemory(), policy, NOW).some(s => s.target === 'train-manager')).toBe(true);
    const head = summaryLines(rows, {}, { hour: NOW.toISOString(), red: false, redSinceMin: null, ledger: 'L', actsLastHour: 'none' }, policy)[0]!;
    expect(head).toStartWith('Unknown:');
    expect(head).toContain('아픔 1');
    expect(head).toContain('저하 0');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
