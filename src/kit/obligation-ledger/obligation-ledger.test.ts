// kit/obligation-ledger — pure judgment on synthetic ledgers (ADMIN-STEWARD-LOOP). Literal expectations (OPS-RULES 11): no real
// filing number, name or document path — ids SIM-* and paths /sim/*.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { readObligationState } from './index.js';
import { join } from 'node:path';
import { dayOf, daysLeft, decideObligations, parseLedger, parseObligationPack, prepCard, questionsCard, rungOf, type ObligationPolicy } from './index.js';

const REPO = join(import.meta.dir, '..', '..', '..');
const shipped = () => parseObligationPack(readFileSync(join(REPO, 'graphs', 'policies', 'admin-obligations.yaml'), 'utf8'));
const policy: ObligationPolicy = { rungs: [30, 7, 1], midDays: 7, questionEveryDays: 7, dayOffsetMin: 540 };
const ledger = (rows: string) => `version: 0\nitems:\n${rows}`;

test('a failed state read is not a fresh empty state', () => {
  const home = mkdtempSync(join(tmpdir(), 'obligation-read-'));
  try {
    expect(readObligationState(home)).toEqual({ carded: [], lastQuestionsAt: null });
    symlinkSync(home, join(home, 'obligations.json'));
    expect(() => readObligationState(home)).toThrow();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

describe('pack', () => {
  test('the shipped pack parses: instance key · consult card · mirrored kinds refused', () => {
    const r = shipped();
    expect(r.errors).toEqual([]);
    expect(r.pack!.ledger).toEqual({ instanceFile: 'instance.yaml', instanceKey: 'obligations_ledger', link: 'ledger.link' });
    expect(r.pack!.cardKind).toBe('consult');
    expect([...r.pack!.neverKinds]).toEqual(['incident', 'decision', 'correction']);
  });
  test('a ledger path in the pack is refused · a mirrored card kind is refused', () => {
    const r = parseObligationPack('version: 1\nledger: { instance_file: instance.yaml, instance_key: obligations_ledger, link: ledger.link, path: /sim/x.yaml }\ncard: { kind: decision, never_kinds: [decision] }\nstatuses: { done: [done] }\n');
    expect(r.pack).toBe(null);
    expect(r.errors).toEqual([
      'ledger.path: unknown key (the ledger location is an instance setting, never a pack value)',
      'card.kind decision is a mirrored kind — cards must stay inside',
    ]);
  });
});

describe('ledger', () => {
  test('dates: quoted · unquoted (YAML Date) · unknown · not a date', () => {
    const r = parseLedger(ledger([
      '  - { id: SIM-A, due: "2027-03-04", status: todo }',
      '  - { id: SIM-B, due: 2027-03-05, status: prep }',
      '  - { id: SIM-C, due: unknown }',
      '  - { id: SIM-D, due: next spring }',
      '  - { id: SIM-A, due: unknown }',
    ].join('\n')))!;
    expect(r.items.map(i => `${i.id}:${i.due}:${i.status}:${i.problem ?? ''}`)).toEqual([
      'SIM-A:2027-03-04:todo:', 'SIM-B:2027-03-05:prep:', 'SIM-C:null:todo:', 'SIM-D:null:todo:due "next spring" is not YYYY-MM-DD — treated as unknown',
    ]);
    expect(r.errors).toEqual(['items[4].id SIM-A repeats']);
  });
  test('not a ledger → null', () => {
    expect(parseLedger('just: text')).toBe(null);
    expect(parseLedger(': : :')).toBe(null);
  });
});

describe('calendar', () => {
  test('today in the instance day · days left · rung', () => {
    expect(dayOf(new Date('2027-01-01T15:30:00Z'), 540)).toBe('2027-01-02');
    expect(dayOf(new Date('2027-01-01T14:59:00Z'), 540)).toBe('2027-01-01');
    expect(daysLeft('2027-01-08', '2027-01-01')).toBe(7);
    expect(daysLeft('2027-03-01', '2027-02-28')).toBe(1);
    expect([31, 30, 8, 7, 2, 1, 0, -1].map(d => rungOf(d, [30, 7, 1]))).toEqual([null, 30, 30, 7, 7, 1, 1, null]);
  });
});

describe('decide', () => {
  const items = parseLedger(ledger([
    '  - { id: SIM-D7, due: "2027-01-08", status: todo, docs: [/sim/a.pdf], human_steps: [서명, 제출] }',
    '  - { id: SIM-LATE, due: "2026-12-30", status: todo }',
    '  - { id: SIM-DONE, due: "2026-12-30", status: done }',
    '  - { id: SIM-WAIT, due: "2027-01-05", status: waiting-human }',
    '  - { id: SIM-Q, due: unknown, human_steps: [기한 확인] }',
  ].join('\n')))!.items;
  const now = new Date('2027-01-01T01:00:00Z');
  test('first read: D-7 · D-7 for the waiting one · overdue · questions — KPI missed 1 · D-7 ready 100', () => {
    const r = decideObligations(items, { carded: [], lastQuestionsAt: null }, shipped().pack!, policy, now);
    expect(r.steps.map(s => s.target)).toEqual(['prep:SIM-D7:2027-01-08:D-7', 'overdue:SIM-LATE:2026-12-30', 'prep:SIM-WAIT:2027-01-05:D-7', 'questions:2027-01-01']);
    expect(r.kpi).toEqual({ deadline_missed: 1, d7_ready_pct: 100 });
  });
  test('carded keys are never re-sent · questions wait question_every_days · an uncarded D-7 item lowers readiness', () => {
    const st = { carded: ['prep:SIM-WAIT:2027-01-05:D-7', 'overdue:SIM-LATE:2026-12-30'], lastQuestionsAt: '2026-12-27T01:00:00Z' };
    const r = decideObligations(items, st, shipped().pack!, policy, now);
    expect(r.steps.map(s => s.target)).toEqual(['prep:SIM-D7:2027-01-08:D-7']);
    expect(r.kpi).toEqual({ deadline_missed: 1, d7_ready_pct: 100 });
    const noWait = items.filter(i => i.id !== 'SIM-WAIT');
    const late = decideObligations(noWait, { carded: [], lastQuestionsAt: null }, shipped().pack!, { ...policy, rungs: [30, 1] }, now);
    expect(late.kpi).toEqual({ deadline_missed: 1, d7_ready_pct: 0 });
  });
});

describe('cards', () => {
  const it = parseLedger(ledger('  - { id: SIM-D7, title: 합성, due: "2027-01-08", status: todo, docs: [/sim/a.pdf], human_steps: [서명, 제출] }'))!.items[0]!;
  test('preparation card: rung · evidence paths · steps in order · person-only · private', () => {
    expect(prepCard('행정 집사', it, 7, 7).split('\n')).toEqual([
      '[행정 집사 → OP · 사람 단계 필요 · D-7] SIM-D7 합성',
      '기한 2027-01-08 (D-7) · 상태 todo · 주기 unknown · 담당 ?',
      '근거 서류 (읽기만 · 원본 수정 없음):',
      '  1. /sim/a.pdf',
      '사람 단계 (순서대로 · 로그인·서명·결제·제출은 사람만):',
      '  1. 서명',
      '  2. 제출',
      '끝나면: 원장 status·receipt 를 영수 경로와 함께 갱신 → 다음 틱이 닫는다',
      '비공개 — 원문·번호를 외부로 옮기지 않는다 · 외부 전달은 OP 승인 범위에서만',
    ]);
  });
  test('question batch names every unknown item', () => {
    const q = questionsCard('행정 집사', [it], 7);
    expect(q.startsWith('[행정 집사 → OP · 확인 질문 묶음 · 7일 1회] 기한 미확정 1건\n1. SIM-D7 합성\n   확인할 것: 서명 → 제출\n   근거: /sim/a.pdf')).toBe(true);
  });
});
