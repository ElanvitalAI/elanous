// kit/qa-ledger — the view's row rules (expectations are independent literals · rule 11).
import { expect, test } from 'bun:test';
import { answerSubject, blockRows, buildLedger, handRows, judgeRows, landRows, mailRows, parseSince, roleOf, type SubjectRules } from './ledger.js';
import { readQaRetroPolicy } from './policy.js';
import { buildRetro, patternsOf, promotionsOf, slotEnd, slotName } from './retro.js';

const R: SubjectRules = { cos: ['COS', 'STEWARD-MAIL'], docPrefixes: ['DOC'], machines: new Set(['JUDGE-BUTLER', 'LAND-GRAPH']) };
const T = Date.parse('2026-11-30T00:00:00Z');
const at = (min: number) => new Date(T + min * 60_000).toISOString();

test('hand questions per land excludes other sources and preserves unknown reads', () => {
  const hands = handRows([1, 2, 3].map(id => ({ id, at: at(id), from: 'HAND-1', to: 'TC', reason: 'WAIT', body: '' })), R);
  const other = mailRows([{ id: 5, at: at(1), from: 'TC', to: 'OP', kind: 'question', refs: [], body: '' }], R);
  const make = (error?: string) => buildLedger(at(0), at(180), [{ source: 'hand', rows: hands, error }, { source: 'mail', rows: other }]);
  const p = readQaRetroPolicy();
  const retro = (ledger: ReturnType<typeof make>, lands: number | null) => buildRetro({ ledger, lands, promotedRules: 0, policy: p, slot: '20261130-01', hq: 'OP', now: new Date(T) });
  expect(retro(make(), 2).kpi.questionsPerLand).toBe(1.5);
  expect(retro(make(), 0).kpi.questionsPerLand).toBeNull();
  expect(retro(make(), null).kpi.questionsPerLand).toBeNull();
  expect(retro(make('read failed'), 2).kpi.questionsPerLand).toBeNull();
});

test('answer subject: COS · auto COS · DOC · machine · seat', () => {
  expect([answerSubject('cos', R), answerSubject('STEWARD-MAIL', R, true), answerSubject('DOC-1', R), answerSubject('LAND-GRAPH', R), answerSubject('TC', R), answerSubject('TC', R, true)])
    .toEqual(['COS', 'auto', 'DOC', 'auto', 'seat', 'auto']);
});

test('roleOf drops trailing number segments only', () => {
  expect(['HAND-01', 'AB-H-QQ-4', 'OP', 'HAND-TUI-D'].map(roleOf)).toEqual(['HAND', 'AB-H-QQ', 'OP', 'HAND-TUI-D']);
});

test('✋ rows: resolve = answer · escalate = closed without · none = unanswered', () => {
  const rows = handRows([
    { id: 1, at: at(0), from: 'HAND-01', to: 'OP', reason: 'DEPENDENCY_WAIT', body: 'a', outcome: { at: at(4), by: 'OP', how: 'resolve' } },
    { id: 2, at: at(1), from: 'HAND-02', to: 'TC', reason: 'HUMAN_DECISION', body: 'b', outcome: { at: at(20), by: 'TC', how: 'escalate' } },
    { id: 3, at: at(2), from: 'HAND-03', to: 'OP', reason: '', body: 'c', outcome: null },
  ], R);
  expect(rows.map(r => [r.id, r.cause, r.answer?.how ?? null, r.waitMin, r.closedWithout ?? null, r.unanswered])).toEqual([
    ['msg:1', 'hand:DEPENDENCY_WAIT', 'hand-outcome:resolve', 4, null, false],
    ['msg:2', 'hand:HUMAN_DECISION', null, null, 'escalated', false],
    ['msg:3', 'hand:-', null, null, null, true],
  ]);
});

test('block rows: answer row wins · auto resume · clock-release · self-resume · outside window / park / other kinds skipped', () => {
  const b = (cell: string, min: number, o: Record<string, unknown> = {}) => ({ op: 'block' as const, at: at(min), version: '0.4.2', cell, by: 'HAND-5', on: 'OP', kind: 'question', ...o });
  const res = (cell: string, min: number, by: string, reason: string) => ({ op: 'resume' as const, at: at(min), version: '0.4.2', cell, by, on: 'OP', reason });
  const rows = blockRows({
    rows: [b('A-1', 0, { about: 'writer' }), res('A-1', 3, 'COS', 'auto-answer:C'),
      b('B-2', 1), res('B-2', 30, 'COS', 'auto-answer:A'),
      b('C-3', 2), res('C-3', 92, 'BLOCK-CLOCK', 'clock-release'),
      b('D-4', 3), res('D-4', 9, 'HAND-5', 'resume'),
      b('E-5', 4, { park: true }), b('F-6', 5, { kind: 'approval' }), b('G-7', 500)],
    answers: [{ at: at(2), version: '0.4.2', cell: 'A-1', blockAt: at(0), by: 'OP', pattern: 'manual', action: 'answer', auto: false, source: 'work-answer' }],
    sinceMs: T, untilMs: T + 240 * 60_000, kinds: ['question', 'receipt', 'decision'],
  }, R);
  expect(rows.map(r => [r.cell, r.cause, r.answer ? `${r.answer.subject}/${r.answer.how}/${r.waitMin}` : null, r.closedWithout ?? null, r.cellGroup])).toEqual([
    ['A-1', 'block:question:writer', 'seat/block-answer:manual/2', null, 'A'],
    ['B-2', 'block:question:-', 'auto/resume:auto-answer/29', null, 'B'],
    ['C-3', 'block:question:-', null, 'clock-release', 'C'],
    ['D-4', 'block:question:-', null, 'self-resume', 'D'],
  ]);
});

test('mail rows: cause = kind/intent ⊕ role pair (COS kept) · first other-sender reply · a rule ref reply is auto', () => {
  const rows = mailRows([
    { id: 10, at: at(0), from: 'HAND-07', to: 'TC', kind: 'question', intent: 'request', refs: ['cell:WORKER-SPEC'], body: 'writer?', reply: { at: at(1), by: 'TC' } },
    { id: 11, at: at(0), from: 'TC', to: 'cos', kind: 'request', intent: 'decision', refs: [], body: 'ok?', reply: { at: at(6), by: 'COS', refs: ['rule:A-proceed'] } },
    { id: 12, at: at(0), from: 'HAND-02', to: 'HAND-15', kind: 'question', intent: null, refs: [], body: 'head?', reply: null },
  ], R);
  expect(rows.map(r => [r.cause, r.cell ?? null, r.answer ? `${r.answer.subject}:${r.answer.by}` : null, r.unanswered])).toEqual([
    ['mail:question:HAND→TC', 'WORKER-SPEC', 'seat:TC', false],
    ['mail:request/decision:TC→COS', null, 'auto:COS', false],
    ['mail:question:HAND→HAND', null, null, true],
  ]);
});

test('judge: first refusal per cell in the window · a later sign answers · land: one per PR×cls · landed answers', () => {
  const j = judgeRows([
    { at: at(1), kind: 'not-signed', subject: 'X-E4', why: 'no E4' }, { at: at(5), kind: 'not-signed', subject: 'X-E4', why: 'no E4' },
    { at: at(9), kind: 'sign', subject: 'X-E4' }, { at: at(2), kind: 'sign-refused', subject: 'Y', why: 'sim' },
  ], { sinceMs: T, untilMs: T + 3_600_000, refusedKinds: ['sign-refused', 'not-signed'], signKinds: ['sign'] }, R);
  expect(j.map(r => [r.cell, r.cause, r.waitMin, r.unanswered])).toEqual([['X-E4', 'judge:not-signed', 8, false], ['Y', 'judge:sign-refused', null, true]]);
  const l = landRows([
    { at: at(1), pr: 7, event: 'refused', cls: 'merge-conflict' }, { at: at(2), pr: 7, event: 'refused', cls: 'merge-conflict' },
    { at: at(3), pr: 7, event: 'refused', cls: 'test-interference' }, { at: at(40), pr: 7, event: 'landed' }, { at: at(4), pr: 8, event: 'refused' },
  ], { sinceMs: T, untilMs: T + 3_600_000, refusedEvents: ['refused'], answerEvents: ['landed'] }, R);
  expect(l.map(r => [r.pr, r.cause, r.waitMin, r.answer?.subject ?? null])).toEqual([[7, 'land:merge-conflict', 39, 'auto'], [7, 'land:test-interference', 37, 'auto'], [8, 'land:-', null, null]]);
});

test('buildLedger: one row per id (first source wins) · time order · source counts ⊕ errors', () => {
  const h = handRows([{ id: 1, at: at(5), from: 'H-1', to: 'OP', reason: 'R', body: '', outcome: null }], R);
  const m = mailRows([{ id: 1, at: at(5), from: 'H-1', to: 'OP', kind: 'question', refs: [], body: '' }, { id: 2, at: at(1), from: 'H-1', to: 'OP', kind: 'question', refs: [], body: '' }], R);
  const l = buildLedger(at(0), at(60), [{ source: 'hand', rows: h }, { source: 'mail', rows: m }, { source: 'judge', rows: [], error: 'unreadable' }]);
  expect(l.rows.map(r => `${r.id}:${r.source}`)).toEqual(['msg:2:mail', 'msg:1:hand']);
  expect(l.sources).toEqual([{ source: 'hand', rows: 1 }, { source: 'mail', rows: 2 }, { source: 'judge', rows: 0, error: 'unreadable' }]);
});

test('parseSince: 4h · 90m · 1d · ISO · junk throws', () => {
  const now = T;
  expect([parseSince('4h', now), parseSince('90m', now), parseSince('1d', now), parseSince('2026-11-29T00:00:00Z', now)])
    .toEqual([T - 14_400_000, T - 5_400_000, T - 86_400_000, Date.parse('2026-11-29T00:00:00Z')]);
  expect(() => parseSince('soon', now)).toThrow('--since');
});

test('slots: local hours ≡ 21 (mod 4) → 01·05·09·13·17·21 · names are local', () => {
  const s = (h: number, m: number) => slotName(slotEnd(new Date(2026, 10, 30, h, m), 4, 21));
  expect([s(0, 30), s(1, 0), s(4, 59), s(9, 7), s(12, 0), s(21, 7), s(23, 59)])
    .toEqual(['20261129-21', '20261130-01', '20261130-01', '20261130-09', '20261130-09', '20261130-21', '20261130-21']);
});

test('the shipped policy reads · promotions skip mail shapes, crown topics and table answers', () => {
  const p = readQaRetroPolicy();
  expect([p.retro.windowH, p.retro.dailyHour, p.retro.promoteMin, p.retro.upstreamOwner.judge]).toEqual([4, 21, 3, 'JUD']);
  const block = (cell: string, about: string, by: string) => ({ op: 'block' as const, at: at(1), version: 'v', cell, by: 'HAND-1', on: 'OP', kind: 'decision', about, _by: by });
  const bl = ['a', 'b', 'c'].flatMap(x => [block(`S-${x}`, 'scope', 'OP'), block(`W-${x}`, 'writer', 'OP')]);
  const rows = [
    ...blockRows({ rows: bl, answers: bl.map(b => ({ at: at(3), version: 'v', cell: b.cell, blockAt: b.at, by: b._by, pattern: 'manual', action: 'answer', auto: false, source: 'work-answer' })), sinceMs: T, untilMs: T + 3_600_000, kinds: ['decision'] }, R),
    ...mailRows([1, 2, 3].map(i => ({ id: i, at: at(i), from: 'HAND-1', to: 'TC', kind: 'question', refs: [], body: '', reply: { at: at(i + 1), by: 'TC' } })), R),
  ];
  expect(promotionsOf(patternsOf(rows), p.retro).map(x => x.cause)).toEqual(['block:decision:writer']);
  const rt = buildRetro({ ledger: buildLedger(at(0), at(240), [{ source: 'block', rows }]), lands: 3, promotedRules: 0, policy: p, slot: '20261130-01', hq: 'OP', now: new Date(T) });
  expect([rt.kpi.questions, rt.kpi.questionsPerLand, rt.meeting.length, rt.hypotheses.some(h => h.includes('질문이 구조 필드를 달지 않는다 — 칸 ref 0/3'))]).toEqual([9, null, 5, true]);
});

// QA-UP-LAND-GH-ERROR — self-retry rows (incident.skip · `to` = the graph itself) are answered by the graph's own
// next row for that PR: a decision / another class / a landing all prove the read recovered. Only a PR whose every
// later row repeats the same refusal stays unanswered.
test('land self-retry: the next non-identical row answers · repeated same refusal stays unanswered', () => {
  const events = [
    { at: at(1), pr: 9, event: 'refused', cls: 'gh-error', why: 'pr re-read failed' },
    { at: at(2), pr: 9, event: 'refused', cls: 'gh-error', why: 'pr re-read failed' },   // same refusal repeats (no answer yet)
    { at: at(3), pr: 9, event: 'decision', why: 'order' },                              // read recovered — the graph decided
    { at: at(1), pr: 10, event: 'refused', cls: 'gh-error', why: 'pr re-read failed' },
    { at: at(2), pr: 10, event: 'refused', cls: 'gh-error', why: 'pr re-read failed' },  // never recovers in the window
  ];
  const rows = landRows(events, { sinceMs: T, untilMs: T + 240 * 60_000, refusedEvents: ['refused'], answerEvents: ['landed'], selfClasses: ['gh-error'] }, R);
  expect(rows.map(r => [r.pr, r.cause, r.to, r.toPath, r.answer ? `${r.answer.subject}/${r.answer.how}` : null, r.unanswered])).toEqual([
    [9, 'land:gh-error', 'LAND-GRAPH', 'graph retry (incident.skip gh-error)', 'auto/land:decision', false],
    [10, 'land:gh-error', 'LAND-GRAPH', 'graph retry (incident.skip gh-error)', null, true],
  ]);
});
