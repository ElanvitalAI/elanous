// kit/fleet-audit · SUP 한 장 — the pure pieces (expectations are independent literals · rule 11).
import { expect, test } from 'bun:test';
import { readSupReportPolicy, supFailedBy, supOverlaps, supProposals, supReportPolicyFrom, supSlot, type SupRow } from './sup-report.js';

test('the shipped table: SUP · AUD · 4h ⊕ 21 · KST · OPS/sup-report · card to OP · six members', () => {
  const p = readSupReportPolicy()!;
  expect([p.space, p.representative, p.windowH, p.dailyHour, p.utcOffsetMin, p.reportDir, p.agendaFile, p.cardTo, p.proposalsMax, p.linesMax])
    .toEqual(['SUP', 'AUD', 4, 21, 540, 'OPS/sup-report', 'agenda.jsonl', 'OP', 3, 3]);
  expect(p.members.map(m => `${m.id}=${m.address}`)).toEqual(['guardian=GUARDIAN', 'run-doctor=RUN-DOCTOR', 'train-manager=TRAIN-MANAGER', 'judge-butler=JUDGE-BUTLER',
    'release-rocket=RELEASE-ROCKET', 'supervisor-auditor=AUD']);
});

test('a refused table is off (null)', () => {
  const base = { version: 1, space: 'SUP', representative: 'AUD', window_h: 4, daily_hour: 21, utc_offset_min: 540, report_dir: 'OPS/sup-report', agenda_file: 'agenda.jsonl',
    card_to: 'OP', proposals_max: 3, lines_max: 3, members: [{ id: 'guardian', address: 'GUARDIAN', label: '수호자' }] };
  expect(supReportPolicyFrom(base)?.members.length).toBe(1);
  expect(supReportPolicyFrom({ ...base, version: 2 })).toBe(null);
  expect(supReportPolicyFrom({ ...base, report_dir: '../x' })).toBe(null);
  expect(supReportPolicyFrom({ ...base, window_h: 0 })).toBe(null);
  expect(supReportPolicyFrom({ ...base, members: [] })).toBe(null);
  expect(supReportPolicyFrom({ ...base, members: [{ id: 'guardian', address: 'GUARDIAN', label: 'a' }, { id: 'guardian', address: 'X', label: 'b' }] })).toBe(null);
});

test('slots: local hours ≡ 21 (mod 4) — 01·05·09·13·17·21 · before 01 = the day before 21 · 21 = daily', () => {
  const p = { windowH: 4, dailyHour: 21, utcOffsetMin: 540 };
  expect(supSlot(new Date('2026-11-30T04:07:00Z'), p)).toEqual({ key: '20261130-13', daily: false, startMs: Date.parse('2026-11-30T04:00:00Z') });
  expect(supSlot(new Date('2026-11-30T07:59:00Z'), p).key).toBe('20261130-13');   // 16:59 KST
  expect(supSlot(new Date('2026-11-30T08:00:00Z'), p).key).toBe('20261130-17');   // 17:00 KST
  expect(supSlot(new Date('2026-11-30T12:22:00Z'), p)).toEqual({ key: '20261130-21', daily: true, startMs: Date.parse('2026-11-30T12:00:00Z') });
  expect(supSlot(new Date('2026-11-30T15:30:00Z'), p).key).toBe('20261130-21');   // 00:30 KST next day
  expect(supSlot(new Date('2026-11-30T16:07:00Z'), p).key).toBe('20261201-01');   // 01:07 KST
});

test('result-contract failures by member address in the window · door rows (checker) count for the representative', () => {
  const p = readSupReportPolicy()!;
  const rb = (by: string, state: string, at: string, checker?: string) => ({ by, state, deadlineAt: at, ...(checker ? { checker } : {}) });
  const rows = [
    rb('RUN-DOCTOR', 'failed', '2026-11-30T03:00:00Z'),
    rb('RUN-DOCTOR', 'failed', '2026-11-29T20:00:00Z'),      // before the window
    rb('GUARDIAN', 'met', '2026-11-30T03:10:00Z'),
    rb('OP', 'failed', '2026-11-30T03:20:00Z', 'auditor'),
    rb('HAND-26', 'failed', '2026-11-30T03:30:00Z'),         // not a SUP member
  ];
  expect(supFailedBy(p, rows, Date.parse('2026-11-30T00:00:00Z'), Date.parse('2026-11-30T04:00:00Z'))).toEqual({ 'RUN-DOCTOR': 1, AUD: 1 });
});

test('overlaps: a KPI two members own or declare · one member alone is not an overlap', () => {
  const p = readSupReportPolicy()!;
  expect(supOverlaps(p, [
    { kpi: 'host_load', declaredBy: ['agent:guardian'], owners: ['guardian'] },
    { kpi: 'land_rate', declaredBy: ['agent:train-manager'], owners: ['run-doctor'] },
    { kpi: 'mail_sla', declaredBy: ['graph:x'], owners: ['steward-mail', 'guardian'] },
  ])).toEqual(['land_rate:run-doctor·train-manager']);
});

test('proposals: stalled first · watch-only before a plain breach · result-contract failures · overlaps · capped', () => {
  const row = (o: Partial<SupRow>): SupRow => ({ id: 'x', label: 'X', address: 'X', tickAgeMin: 5, stalled: false, kpi: 'ok', breachMin: null, watchOnly: false, outcomeFailed: 0, overlaps: [], state: '이상', ...o });
  const rows = [row({ label: 'A', kpi: 'breach', breachMin: 30 }), row({ label: 'B', kpi: 'breach', breachMin: 130, watchOnly: true }), row({ label: 'C', stalled: true, tickAgeMin: 120 }),
    row({ label: 'D', outcomeFailed: 2 })];
  expect(supProposals(rows, 3).map(x => x.split(' ')[0])).toEqual(['C', 'B', 'A']);
  expect(supProposals(rows, 10).length).toBe(4);
  expect(supProposals([], 3)).toEqual([]);
});
