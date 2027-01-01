// kit/fleet-audit/accountability — literal expectations (OPS-RULES 11: the numbers below are independent literals, not the policy's).
import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { judgeFleet, verdictCell, type FleetPolicy, type FleetReading } from './index.js';
import { acctFlags, effectRatio, opProxyCount, parseAcctPolicy, raiseFailures, readAcctPolicy, tickRunRatio, unansweredMailByRecipient, type AcctPolicy } from './accountability.js';

const P: AcctPolicy = parseAcctPolicy({
  op_proxy: { senders: ['OP', 'CLAUDE-OP'], marker: '대행', window_h: 2, degraded_at: 1, sick_at: 3 },
  primary_breach: { sick_after_min: 120 },
  action_effect: { repeat_same_pair: 3, min_acts: 3, degraded_below_pct: 50 }, // 출처: #45351 (sup-audit-kpi.yaml 모양의 독립 리터럴)
  tick_run: { ran_statuses: ['done', 'memo-skipped'], min_windows: 3, degraded_below_pct: 90 }, // 출처: #45351 (sup-audit-kpi.yaml 모양의 독립 리터럴)
  prescription_overdue: { degraded_at: 1 },
  unanswered_mail: { window_h: 2, degraded_at: 1, sick_at: 10 },
  effect_repair: { rounds: 3, daily_limit: 1 },
  prescriptions_unconsumed: { degraded_at: 1 },
  outcome_raise_failure: { ledger: 'loops/f.jsonl' },
});

test('the shipped policy parses · a missing field is refused', () => {
  expect(readAcctPolicy().error).toBe(null);
  expect(() => parseAcctPolicy({ op_proxy: {} })).toThrow('sup-audit-kpi');
  expect(() => parseAcctPolicy({ ...structuredClone({ op_proxy: { senders: ['OP'], marker: 'x', window_h: 1, degraded_at: 3, sick_at: 1 } }) })).toThrow();
});

test('unanswered mail counts only open requests from the past 24 hours', () => {
  const db = new Database(':memory:');
  try {
    db.run('CREATE TABLE msg_messages (id INTEGER, recipient TEXT, sender TEXT, created_at TEXT, expires_at TEXT, kind TEXT, intent TEXT, needs_ack INTEGER, reply_to INTEGER)');
    const put = db.query('INSERT INTO msg_messages VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
    put.run(1, 'BRD', 'OP', '2026-12-23T11:59:59.000Z', null, 'request', 'request', 1, null);
    put.run(2, 'BRD', 'OP', '2026-12-24T11:00:00.000Z', null, 'request', 'request', 1, null);
    put.run(3, 'BRD', 'OP', '2026-12-24T10:00:00.000Z', null, 'request', 'request', 1, null);
    put.run(4, 'OP', 'BRD', '2026-12-24T11:30:00.000Z', null, 'reply', 'reply', 0, 3);
    put.run(5, 'BRD', 'OP', '2026-12-25T13:00:00.000Z', null, 'request', 'request', 1, null);
    put.run(6, 'BRD', 'OP', '2026-12-23T12:00:00.000Z', null, 'request', 'request', 1, null);
    expect(unansweredMailByRecipient(db, new Date('2026-12-24T12:00:00Z'), readAcctPolicy().policy!).get('BRD')).toBe(2);
  } finally { db.close(); }
});

test('live unanswered mail applies the response grace after informational, answered and expiry filters', () => {
  const db = new Database(':memory:');
  try {
    db.run('CREATE TABLE msg_messages (id INTEGER, recipient TEXT, sender TEXT, created_at TEXT, expires_at TEXT, kind TEXT, intent TEXT, needs_ack INTEGER, reply_to INTEGER)');
    const put = db.query('INSERT INTO msg_messages VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
    put.run(1, 'TC', 'OP', '2026-12-12T02:00:00.000Z', null, 'request', 'request', 1, null);
    put.run(2, 'TC', 'OP', '2026-12-12T04:59:00.000Z', null, 'request', 'request', 1, null);
    const policy = readAcctPolicy().policy!;
    expect(unansweredMailByRecipient(db, new Date('2026-12-12T05:00:00Z'), policy, policy.opProxy.windowH).get('TC')).toBe(1);
  } finally { db.close(); }
});

test('OP proxy: proxy sender ⊕ marker ⊕ the address word-bounded', () => {
  const rows = [{ sender: 'OP', body: 'BRD 대행' }, { sender: 'claude-op', body: '[Claude OP 대행] BRD 처분 · BRD-PR 아님' }, { sender: 'OP', body: 'BRD 처분' },
    { sender: 'DSP', body: 'BRD 대행' }, { sender: 'OP', body: 'BRDX 대행' }];
  expect(opProxyCount(rows, 'brd', P)).toBe(2);
});

test('effect ratio: same (action, target) ≥3× = no effect · under min_acts = unknown', () => {
  const a = (action: string, target: string) => ({ status: 'acted', action, target });
  expect(effectRatio([a('r', 'x'), a('r', 'x'), a('r', 'x'), a('o', 'y')], P)).toBe(0.25);
  expect(effectRatio([a('r', 'x'), { status: 'failed', action: 'r', target: 'x' }], P)).toBe(null);
  expect(effectRatio([a('r', 'x'), a('r', 'y'), a('r', 'z')], P)).toBe(1);
});

test('tick run ratio and flags', () => {
  expect(tickRunRatio(['done', 'stale-skipped', 'stale-skipped', 'memo-skipped'], P)).toBe(0.5);
  expect(tickRunRatio(['done'], P)).toBe(null);
  expect(acctFlags({ opProxy: 0, effectRatio: 1, tickRun: 1, overdue: 0, unansweredMail: 0, prescriptionsUnconsumed: 0 }, 0, P)).toEqual({ flags: [], health: 'ok', unmeasured: [] });
  // an unread breach clock is «모름», never «not in breach» (Terra #45351 r2)
  expect(acctFlags({ opProxy: 0, effectRatio: 1, tickRun: 1, overdue: 0, unansweredMail: 0, prescriptionsUnconsumed: 0 }, null, P)).toEqual({ flags: [], health: 'unknown', unmeasured: ['kpiBreach'] });
  expect(acctFlags({ opProxy: 1, effectRatio: null, tickRun: null, overdue: null, unansweredMail: null, prescriptionsUnconsumed: null }, 30, P)).toEqual({ flags: ['op-proxy'], health: 'degraded', unmeasured: ['effectRatio', 'tickRun', 'overdue', 'unansweredMail', 'prescriptionsUnconsumed'] });
  expect(acctFlags({ opProxy: 3, effectRatio: 0.2, tickRun: 0.5, overdue: 1, unansweredMail: 0, prescriptionsUnconsumed: 0 }, 2520, P))
    .toEqual({ flags: ['breach-long', 'op-proxy', 'low-effect', 'tick-starved', 'prescription-overdue'], health: 'sick', unmeasured: [] });
  expect(acctFlags({ opProxy: null, effectRatio: null, tickRun: null, overdue: null, unansweredMail: null, prescriptionsUnconsumed: null }, 0, P)).toEqual({ flags: [], health: 'unknown', unmeasured: ['opProxy', 'effectRatio', 'tickRun', 'overdue', 'unansweredMail', 'prescriptionsUnconsumed'] });
});

test('raise failures in the window', () => {
  const t = ['{"at":"2026-12-11T03:00:00Z","incident":"absent:x","error":"ledger busy"}', 'bad', '{"at":"2026-12-10T03:00:00Z","incident":"old","error":"e"}'].join('\n');
  expect(raiseFailures(t, Date.parse('2026-12-11T02:00:00Z'), Date.parse('2026-12-11T04:00:00Z'))).toEqual({ n: 1, last: 'absent:x: ledger busy' });
});

test('an unread fact is «모름» in the ledger cell — never «정상» alone · the read facts still judge (Terra #45351 r1)', () => {
  const FP: FleetPolicy = { windowMin: 60, staleTickMin: 45, staleCadenceX: 2, watchOnlyBreachMin: 120, falseGreenUnactedMin: 3, rungWaitMin: 60, healMaxPerTick: 3, redWatchOnlyMin: 2, redAfterMin: 180, // 출처: #45351 (fleet-audit.test.ts 의 P 와 같은 독립 리터럴)
    partial: 0.5, summaryLinesMax: 6, weights: { outcome: 30, response: 20, proactive: 15, robust: 15, judgment: 10, sustain: 10 }, acct: P };
  const now = new Date('2026-12-11T03:00:00Z');
  const r = (id: string, acct: FleetReading['acct']): FleetReading => ({ id, l0: 'OP', trigger: null, cadenceMin: 15, level: 'live', tickAt: '2026-12-11T02:55:00Z', tickError: null, kpiState: 'ok', kpi: 0,
    breachSince: null, acted: 1, failed: 0, refused: 0, topRefusal: null, escalated: false, lessons: 0, ...(acct ? { acct } : {}) });
  const all = { opProxy: 0, effectRatio: 1, tickRun: 1, overdue: 0, unansweredMail: 0, prescriptionsUnconsumed: 0 };
  const v = judgeFleet([r('all-unread', undefined), r('one-unread', { opProxy: 2, effectRatio: 1, tickRun: null, overdue: 0, unansweredMail: 0, prescriptionsUnconsumed: 0 }), r('all-read', all),
    r('quiet-unread', { ...all, tickRun: null }), { ...r('kpi-unknown', all), kpiState: 'unknown' }, { ...r('breach-no-start', all), kpiState: 'breach', breachSince: null }], FP, now);
  expect(v.map(verdictCell)).toEqual(['모름 (모름: OP 대행·행동 효과·틱 실행·처방 기한·미답 우편·소비자 없는 처방)', '저하 — OP 대행 (모름: 틱 실행)', '정상', '모름 (모름: 틱 실행)',
    '모름 (모름: KPI 위반 여부·지속)', '모름 (모름: KPI 위반 여부·지속)']);
  // responsibility: an unread half scores partial, never full (proxy unread · overdue 0 → 10 of 20, not 20)
  const half = judgeFleet([r('proxy-unread', { ...all, opProxy: null })], FP, now)[0]!;
  expect(half.score.response).toBe(10);
});

test('verification rows do not count as repeated actions in effect ratio', () => {
  const action = { status: 'acted', action: 'fleet-bulk-open', target: '61a3249ab702429988d8b74dce8bfe5167ad295a' };
  const verified = { ...action, verification: 'met' as const };
  expect(effectRatio([action, verified, action, verified, { status: 'acted', action: 'retry', target: 'other' }], P)).toBe(1);
  expect(effectRatio([action, verified], P)).toBe(null);
});

test('reply debt and unconsumed prescriptions flag independently', () => {
  const clear = { opProxy: 0, effectRatio: 1, tickRun: 1, overdue: 0, unansweredMail: 0, prescriptionsUnconsumed: 0 };
  expect(acctFlags({ ...clear, unansweredMail: 1 }, 0, P)).toMatchObject({ health: 'degraded', flags: ['unanswered-mail'] });
  expect(acctFlags({ ...clear, unansweredMail: 10 }, 0, P)).toMatchObject({ health: 'sick', flags: ['unanswered-mail'] });
  expect(acctFlags({ ...clear, prescriptionsUnconsumed: 1 }, 0, P)).toMatchObject({ health: 'degraded', flags: ['prescriptions-unconsumed'] });
});
