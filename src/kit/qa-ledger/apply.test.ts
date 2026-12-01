// QA-RETRO-APPLY — the pure apply decisions (independent literal expectations · rule 11).
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { activePromotions, agendaKeyOf, decideApply, decisionItems, overdueRefs, overlayRules, ruleOfShape, type ApplyRow } from './apply.js';
import { blockRows, type SubjectRules } from './ledger.js';
import { readQaRetroPolicy } from './policy.js';
import { patternsOf, promotionsOf } from './retro.js';
import { readStewardMailPolicy } from '../mail-route/steward-mail.js';

const R: SubjectRules = { cos: ['COS'], docPrefixes: ['DOC'], machines: new Set(['LAND-GRAPH']) };
const T = Date.parse('2026-12-01T00:00:00.000Z');
const at = (m: number) => new Date(T + m * 60_000).toISOString();
const NOW = new Date(T + 240 * 60_000);

function rows(n: number, kind: string, pattern: string, action: string, otherAt = -1) {
  const blocks = Array.from({ length: n }, (_, i) => ({ op: 'block' as const, at: at(i * 10), version: '0.4.2', cell: `C-${i}`, by: 'HAND-1', on: 'OP', kind }));
  const answers = blocks.map((b, i) => ({ at: at(i * 10 + 2), version: '0.4.2', cell: b.cell, blockAt: b.at, by: 'OP', pattern: i === otherAt ? 'C' : pattern, action: i === otherAt ? 'proceed' : action, auto: false, source: 'work-answer' }));
  return blockRows({ rows: blocks, answers, sinceMs: T, untilMs: T + 240 * 60_000, kinds: ['question', 'receipt', 'decision'] }, R);
}

test('ruleOfShape: block kind ⊕ about → when · about «-» = kind only · other sources none', () => {
  expect(ruleOfShape('block:decision:-', 'A-release')).toEqual({ pattern: 'A', action: 'release', when: { kind: 'decision' } });
  expect(ruleOfShape('block:question:writer', 'C-proceed')).toEqual({ pattern: 'C', action: 'proceed', when: { kind: 'question', about: 'writer' } });
  expect(ruleOfShape('hand:DEPENDENCY_WAIT', 'A-release')).toBeNull();
});

test('decideApply: one rule ≥ 90% → promote · 4/5 = 80% → stays with OP · already in the table · revoked · free answer', () => {
  const p = readQaRetroPolicy();
  const table = { rules: [{ pattern: 'B', when: { kind: 'receipt' }, action: 'proceed' }], answers: ['A-release', 'B-proceed', 'C-proceed'] };
  const go = (qa: ReturnType<typeof rows>, ledger: ApplyRow[] = []) => decideApply({ proposals: promotionsOf(patternsOf(qa), p.retro), rows: qa, ledger, table, policy: p, slot: '20261201-09', now: NOW });
  const ok = go(rows(4, 'decision', 'A', 'release'));
  expect(ok.promote.map(x => [x.cause, x.rule, x.count, x.share, x.before, x.ids.length])).toEqual([
    ['block:decision:-', { pattern: 'A', action: 'release', when: { kind: 'decision' } }, 4, 1, { count: 4, seat: 4, auto: 0 }, 3],
  ]);
  expect(go(rows(10, 'decision', 'A', 'release', 0)).promote.length).toBe(1);   // 9/10 = 90%
  // 4 of 5 answered A-release, one C-proceed → still a proposal (same «how» 80%) but the same table rule is only 80% < 90%
  expect(go(rows(5, 'decision', 'A', 'release', 0)).skipped).toEqual([{ cause: 'block:decision:-', why: '같은 표 규칙 80% < 90%' }]);
  expect(go(rows(4, 'receipt', 'B', 'proceed')).skipped).toEqual([{ cause: 'block:receipt:-', why: '같은 규칙이 이미 표에 있다(표가 왜 못 맞췄는지 = 구조 필드 문제)' }]);
  const revoked: ApplyRow[] = [{ op: 'revoke', at: at(0), cause: 'block:decision:-', by: 'OP', why: 'x' }];
  expect(go(rows(4, 'decision', 'A', 'release'), revoked).skipped).toEqual([{ cause: 'block:decision:-', why: '한 번 해제된 꼴 — 다시 정하는 것은 OP' }]);
  expect(go(rows(4, 'decision', 'manual', 'answer')).skipped[0]!.why).toBe('답이 표 규칙이 아니다(«seat/block-answer:manual» = 자유 답 · 표에 옮길 답 내용이 없다) → 하루 회고 안건(OP)');
});

test('pattern G (#41200 영수 대기 ⊕ 자기 열린 PR → release) is a table rule code · promoted only when the table carries G-release', () => {
  const p = readQaRetroPolicy();
  const qa = rows(4, 'receipt', 'G', 'release');
  expect(qa.map(r => r.answer?.rule)).toEqual(['G-release', 'G-release', 'G-release', 'G-release']);
  const go = (answers: string[]) => decideApply({ proposals: promotionsOf(patternsOf(qa), p.retro), rows: qa, ledger: [], table: { rules: [], answers }, policy: p, slot: '20261201-09', now: NOW });
  expect(go(['G-release']).promote.map(x => [x.cause, x.rule])).toEqual([['block:receipt:-', { pattern: 'G', action: 'release', when: { kind: 'receipt' } }]]);
  expect(go(['A-release']).skipped).toEqual([{ cause: 'block:receipt:-', why: '표에 답 문장 G-release 이 없다' }]);
});

test('ledger: the last promote/revoke per shape wins · overlay = the rules in force', () => {
  const rule = { pattern: 'A', action: 'release', when: { kind: 'decision' } };
  const promote: ApplyRow = { op: 'promote', at: at(0), slot: '20261201-09', cause: 'block:decision:-', rule, share: 1, count: 4, before: { count: 4, seat: 4, auto: 0 }, ids: ['a', 'b', 'c'] };
  expect(overlayRules([promote])).toEqual([{ pattern: 'A', when: { kind: 'decision' }, action: 'release' }]);
  expect(activePromotions([promote, { op: 'revoke', at: at(1), cause: 'block:decision:-', by: 'OP', why: 'x' }])).toEqual([]);
});

test('steward reads the override key after the built-in rules · a broken promoted rule is skipped with a problem', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qa-apply-'));
  try {
    const over = join(dir, 'steward-mail.yaml');
    writeFileSync(over, 'blockAnswerPromoted:\n  rules:\n    - { pattern: A, when: { kind: decision }, action: release }\n    - { pattern: Z, when: { kind: x }, action: release }\n');
    const base = readStewardMailPolicy({ override: join(dir, 'none.yaml') });
    const p = readStewardMailPolicy({ override: over });
    expect(p.blockAnswer.rules.length).toBe(base.blockAnswer.rules.length + 1);
    expect(p.blockAnswer.rules.at(-1)).toEqual({ pattern: 'A', when: { kind: 'decision' }, action: 'release' });
    expect(p.problems.some(x => x.startsWith(`blockAnswer.rules[${base.blockAnswer.rules.length + 1}]`))).toBe(true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('agenda: kpi items keyed by metric (numbers change) · decided refs drop · overdue once per ref', () => {
  const a = (text: string, kind: 'kpi' | 'org', refs: string[] = []) => ({ at: at(0), retro: '20261201-09', kind, text, refs });
  expect(agendaKeyOf(a('KPI 기준 밖 — 질문/착지 31.5 > 15 (목표값 조정 또는 상류 수리)', 'kpi'))).toBe(agendaKeyOf(a('KPI 기준 밖 — 질문/착지 12 > 15 (목표값 조정 또는 상류 수리)', 'kpi')));
  expect(agendaKeyOf(a('KPI 기준 밖 — 질문/착지 31.5 > 15', 'kpi'))).not.toBe(agendaKeyOf(a('KPI 기준 밖 — 답 지연 p50 40분 > 30분', 'kpi')));
  const items = decisionItems([a('KPI 기준 밖 — 질문/착지 31 > 15', 'kpi'), a('KPI 기준 밖 — 질문/착지 33 > 15', 'kpi'), a('x 이관', 'org', ['hand:X'])], '20261201', new Set());
  expect(items.map(i => [i.kind, i.text, /^qa-agenda:20261201:[0-9a-f]{8}$/u.test(i.ref)])).toEqual([['kpi', 'KPI 기준 밖 — 질문/착지 33 > 15', true], ['org', 'x 이관', true]]);
  const deliver: ApplyRow = { op: 'deliver', at: at(0), date: '20261201', to: 'OP', mail: 7, items };
  const H = 3_600_000;
  expect(overdueRefs([deliver], new Set(), T + 7 * H, 8 * H)).toEqual([]);
  expect(overdueRefs([deliver], new Set([items[0]!.ref]), T + 8 * H, 8 * H)).toEqual([items[1]!.ref]);
  const signal: ApplyRow = { op: 'signal', at: at(480), slot: '20261201-09', to: 'CLAUDE-OP', refs: [items[1]!.ref], mail: 8 };
  expect(overdueRefs([deliver, signal], new Set([items[0]!.ref]), T + 12 * H, 8 * H)).toEqual([]);
});
