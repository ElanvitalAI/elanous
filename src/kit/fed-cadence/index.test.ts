import { describe, expect, test } from 'bun:test';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { FED_CADENCE_FILE, cadenceLine, cardFormat, parseFedCadence, scoreCadence, type CadenceRow, type FedCadencePolicy } from './index.js';
import { liveCadence } from './live.js';

const shipped = (): FedCadencePolicy => {
  const { policy, errors } = parseFedCadence(readFileSync(FED_CADENCE_FILE, 'utf8'));
  expect(errors).toEqual([]);
  return policy!;
};

const H = 3_600_000; const M = 60_000;
const T0 = Date.parse('2026-12-03T01:00:00Z');
const CARD = 'KPI: 착지 12/h vs 목표 10\n원인: 없음\n행동: JUD-B 리뷰 2건\n결정: 없음';
let seq = 0;
const row = (sender: string, recipient: string, kind: string, atMs: number, body = CARD, refs?: string[]): CadenceRow =>
  ({ id: ++seq, sender, recipient, kind, body, atMs, ...(refs ? { refs } : {}) });

/** A clean hour starting at t: every coordinator reports, COS briefs, OP bulletins, `extraToOp` routine mails to OP. */
function cleanHour(p: FedCadencePolicy, t: number, extraToOp = 3): CadenceRow[] {
  const rows = p.coordinators.map(c => row(c, 'COS', 'status-card', t - 2 * M));
  rows.push(row('COS', 'OP', 'report', t + 10 * M, '취합'));
  rows.push(row('OP', 'ALL', 'bulletin', t + 15 * M, '공보'));
  for (let i = 0; i < extraToOp; i++) rows.push(row('TC', 'OP', 'question', t + 20 * M + i * M, '❓'));
  return rows;
}

describe('fed-cadence policy', () => {
  test('shipped table parses with :00 → COS → OP order and no stage key', () => {
    const p = shipped();
    expect(p.windowMs).toBe(H);
    expect(p.reportDueMs <= p.cosDueMs && p.cosDueMs <= p.opDueMs).toBe(true);
    expect(p.urgentTokens).toEqual(['LOAD-NEURON-FIRE', 'KPI-DROP-WHY']);
  });
  test('refuses an out-of-order schedule', () => {
    const text = readFileSync(FED_CADENCE_FILE, 'utf8').replace('cos_due_min: 12', 'cos_due_min: 30');
    const r = parseFedCadence(text);
    expect(r.policy).toBeNull();
    expect(r.errors.join()).toContain('report_due_min ≤ cos_due_min ≤ op_due_min');
  });
});

describe('cardFormat', () => {
  const p = shipped();
  test('4 lines with no decision = ok', () => expect(cardFormat(CARD, p)).toEqual({ ok: true, missing: [], decisions: 0 }));
  test('missing 원인 line', () => expect(cardFormat('KPI: x\n행동: y\n결정: 없음', p).missing).toEqual(['원인']));
  test('two decisions > decision_max 1', () => {
    const f = cardFormat('KPI: x\n원인: y\n행동: z\n결정 필요: A 승인 · B 배정', p);
    expect(f.decisions).toBe(2); expect(f.ok).toBe(false);
  });
});

describe('scoreCadence', () => {
  const p = shipped();
  test('two clean consecutive windows = ok, 100%', () => {
    const rows = [...cleanHour(p, T0), ...cleanHour(p, T0 + H)];
    const r = scoreCadence(p, rows, T0 - 5 * M, T0 + 2 * H);
    expect(r.windows.length).toBe(2);
    expect(r.arrivalRate).toBe(1); expect(r.formatRate).toBe(1); expect(r.cosRate).toBe(1);
    expect(r.bulletins).toBe(2); expect(r.bulletinTarget).toBe(2);
    expect(r.opInboundPerHourMax).toBe(4); // 3 routine ⊕ the COS brief
    expect(r.alerts).toEqual([]); expect(r.ok).toBe(true);
    expect(cadenceLine(r, p)).toContain('✅ 보고 100%/90%');
  });
  test('a missing report → alert ⊕ why line, arrival below target', () => {
    const rows = [...cleanHour(p, T0), ...cleanHour(p, T0 + H)].filter(x => !(x.sender === 'JUD' && x.atMs > T0 + 30 * M));
    const r = scoreCadence(p, rows, T0, T0 + 2 * H);
    expect(r.arrivalRate).toBeCloseTo(9 / 10);
    expect(r.alerts).toEqual(['02:00Z JUD 보고 누락']);
    expect(r.whyCard[0]).toContain('JUD: 02:00Z 보고가 없습니다');
    expect(r.ok).toBe(true); // 90% meets arrival_rate_min 0.9
  });
  test('format violation counted, not a miss', () => {
    const rows = cleanHour(p, T0).map(x => (x.sender === 'UX' ? { ...x, body: 'KPI: x\n행동: y' } : x));
    const r = scoreCadence(p, rows, T0, T0 + H);
    expect(r.arrivalRate).toBe(1); expect(r.formatRate).toBeCloseTo(4 / 5);
    expect(r.alerts[0]).toContain('UX 형식 위반');
  });
  test('missing OP bulletin and COS brief → not ok', () => {
    const rows = cleanHour(p, T0).filter(x => x.sender !== 'OP' && x.sender !== 'COS');
    const r = scoreCadence(p, rows, T0, T0 + H);
    expect(r.alerts).toEqual(['01:00Z COS 취합 누락', '01:00Z OP 공보 누락']);
    expect(r.ok).toBe(false);
  });
  test('urgent rows pass outside the budget; routine overflow alerts', () => {
    const rows = [...cleanHour(p, T0, 9),
      row('RES', 'OP', 'alert', T0 + 40 * M, '🚨 LOAD-NEURON-FIRE mshq load 30'),
      row('TF', 'OP', 'alert', T0 + 41 * M, 'kpi drop', ['KPI-DROP-WHY:land'])];
    const r = scoreCadence(p, rows, T0, T0 + H);
    expect(r.urgentPassed).toBe(2); expect(r.opInboundPerHourMax).toBe(10); expect(r.ok).toBe(true);
    const over = scoreCadence(p, [...rows, row('MK', 'OP', 'info', T0 + 50 * M, 'news')], T0, T0 + H);
    expect(over.alerts).toEqual(['01:00Z OP 수신 11/h > 10']); expect(over.ok).toBe(false);
  });
  test('a window whose OP deadline has not passed is not scored yet', () => {
    const r = scoreCadence(p, cleanHour(p, T0), T0, T0 + H, T0 + 10 * M);
    expect(r.windows.length).toBe(0);
  });
});

describe('30-minute machine scan against a SQLite ledger', () => {
  test('half-hour cannot pass an unfinished hourly budget; next scans reconcile ledger and board line', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cadence-scan-'));
    const path = join(dir, 'messages.db');
    const db = new Database(path);
    try {
      db.run('CREATE TABLE msg_messages (id INTEGER PRIMARY KEY, sender TEXT, recipient TEXT, kind TEXT, body TEXT, created_at TEXT, refs_json TEXT)');
      const insert = db.prepare('INSERT INTO msg_messages VALUES (?, ?, ?, ?, ?, ?, ?)');
      const p = shipped();
      // Ten nonurgent mails before :30, one more after :30: no premature green.
      const rows = [...cleanHour(p, T0, 9), row('MK', 'OP', 'info', T0 + 45 * M, 'overflow')];
      for (const r of rows) insert.run(r.id, r.sender, r.recipient, r.kind, r.body, new Date(r.atMs).toISOString(), JSON.stringify(r.refs ?? []));
      const half = liveCadence(0.5, T0 + 30 * M, path);
      expect(half.report.windows).toHaveLength(0);
      expect(half.report.ok).toBe(false);
      const full = liveCadence(1, T0 + H, path);
      expect(full.report.windows).toHaveLength(1);
      expect(full.report.arrivalRate).toBe(1);
      expect(full.report.cosRate).toBe(1);
      expect(full.report.bulletins).toBe(1);
      expect(full.report.opInboundPerHourMax).toBe(11);
      expect(full.report.ok).toBe(false);
      expect(cadenceLine(full.report, full.policy)).toContain('OP 수신 최대 11/h(≤10)');
      const nextHalf = liveCadence(1.5, T0 + H + 30 * M, path);
      expect(nextHalf.report.windows).toHaveLength(1);
      expect(cadenceLine(nextHalf.report, nextHalf.policy)).toBe(cadenceLine(full.report, full.policy));
    } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('two consecutive SQLite ledger windows', () => {
  test('completed scans reconcile both windows and the cadence line, including a second-window miss', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cadence-two-windows-'));
    const path = join(dir, 'messages.db');
    const db = new Database(path);
    try {
      db.run('CREATE TABLE msg_messages (id INTEGER PRIMARY KEY, sender TEXT, recipient TEXT, kind TEXT, body TEXT, created_at TEXT, refs_json TEXT)');
      const insert = db.prepare('INSERT INTO msg_messages VALUES (?, ?, ?, ?, ?, ?, ?)');
      const p = shipped();
      const rows = [...cleanHour(p, T0), ...cleanHour(p, T0 + H)];
      for (const r of rows) insert.run(r.id, r.sender, r.recipient, r.kind, r.body, new Date(r.atMs).toISOString(), JSON.stringify(r.refs ?? []));
      const first = liveCadence(1, T0 + H, path);
      expect(first.report.windows).toHaveLength(1);
      expect(first.report.ok).toBe(true);
      expect(cadenceLine(first.report, first.policy)).toContain('공보 1/1');
      const both = liveCadence(2, T0 + 2 * H, path);
      expect(both.report.windows).toHaveLength(2);
      expect(both.report.arrivalRate).toBe(1);
      expect(both.report.cosRate).toBe(1);
      expect(both.report.bulletins).toBe(2);
      expect(both.report.ok).toBe(true);
      expect(cadenceLine(both.report, both.policy)).toContain('공보 2/2 · OP 수신 최대 4/h(≤10) · 긴급 통과 0 · 창 2');
      db.run("DELETE FROM msg_messages WHERE sender = 'COS' AND created_at = ?", [new Date(T0 + H + 10 * M).toISOString()]);
      const missing = liveCadence(2, T0 + 2 * H, path);
      expect(missing.report.cosRate).toBe(0.5);
      expect(missing.report.ok).toBe(false);
      expect(missing.report.alerts).toContain('02:00Z COS 취합 누락');
      expect(cadenceLine(missing.report, missing.policy)).toContain('⚠ 보고 100%/90% · 형식 100% · COS 50%');
    } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('empty and remote-hand ledgers', () => {
  const p = shipped();
  test('no report arrived → format is «해당 없음», not 100%', () => {
    const r = scoreCadence(p, [], T0, T0 + H, T0 + 2 * H);
    expect(r.formatRate).toBeNull();
    expect(cadenceLine(r, p)).toContain('형식 해당 없음');
  });
  test('a remote hand without --db refuses the partial local ledger', () => {
    const prev = process.env.ELANOUS_HQ_ELN;
    process.env.ELANOUS_HQ_ELN = '/x/.hq-bin/eln';
    try { expect(() => liveCadence(1)).toThrow('remote hand'); }
    finally { if (prev === undefined) delete process.env.ELANOUS_HQ_ELN; else process.env.ELANOUS_HQ_ELN = prev; }
  });
});
