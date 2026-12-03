// QUESTION-TO-POLICY-GATE ⊕ QUESTION-GATE-NO-DROP — the 5-form slice: the SAME five synthetic questions to OP, each
// carrying its producer's structured ref, all hit policy rules → 5 mails DELIVERED to the COS batch (never 0 sent), each
// with its door and owner (칸 소유 풀 공개 · WIP 반납 · 하위 칸 개설 · 은퇴 · 사람 몫). Rules match refs only — the body
// is never read. Literal expectations (rule 11): bodies, refs and rule ids are written out, never inferred.
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { QUESTION_POLICY_FILE, loadQuestionPolicy, questionPolicyFrom, questionPolicyNote, questionPolicyVerdict, readQuestionKpi, type QuestionPolicy } from '../src/kit/mail-route/question-policy.js';
import { routeAtEntrance, type EntranceEnvelope } from '../src/kit/mail-route/entrance.js';

const roots: string[] = [];
afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });

const FROM = 'HAND-20';

/** The five canonical synthetic questions (#263051) — sent to OP, one per rule, with the producer's structured ref. */
const FIVE: ReadonlyArray<{ readonly name: string; readonly body: string; readonly refs: string[]; readonly rule: string }> = [
  { name: '칸 소유 → 풀 공개', body: '조율자(OP)가 소유로 묶여서 풀 READY 0 인 코드 칸이 있습니다. 풀로 공개할까요?', refs: ['cell:QPG-POOL-1', 'cause:coordinator-owned-pool-empty'], rule: 'coordinator-cell-pool-release' },
  { name: '닫힌 손 → WIP 반납·승계', body: '닫힌 손이 WIP 칸을 잡고 있습니다. 반납하고 승계할까요?', refs: ['cell:QPG-WIP-1', 'cause:closed-hand-wip'], rule: 'closed-hand-wip-release' },
  { name: '옛 빌드·고장 손 → 은퇴', body: '옛 빌드 손이 읽기 전용에 갇혔습니다. 은퇴시킬까요?', refs: ['cell:QPG-RETIRE-1', 'cause:stale-build-hand'], rule: 'stale-broken-hand-retire' },
  { name: '선행 칸 없음 → 하위 칸 개설', body: '선행 칸이 없어서 막혔습니다. 하위 칸을 개설해 줄까요?', refs: ['cell:QPG-SUBCELL-1', 'cause:missing-subcell'], rule: 'subcell-open-delegated' },
  { name: '사람 몫 → CROWN 카드 직행', body: 'SSH 키 설정은 사람 몫입니다. OP에 올릴까요, 미룰까요?', refs: ['cell:QPG-CROWN-1', 'cause:human-only'], rule: 'human-only-crown-card-direct' },
];

const env = (e: Partial<EntranceEnvelope>): EntranceEnvelope =>
  ({ from: FROM, to: 'OP', body: 'x', kind: 'question', ...(e as object) }) as EntranceEnvelope;
/** Live-shaped entrance opts: the policy file ON, the live ladder/lookups OFF (bun test), KPI into the temp dir. */
const opts = (dir: string) => ({ classifyHand: null, cells: null, parentOf: null, upwardPolicy: null, upwardLadder: null, isLive: () => true, questionPolicy: loadQuestionPolicy(), questionLedgerDir: dir });

describe('policy file', () => {
  test('the shipped question-routing.yaml parses and carries the five rules', () => {
    expect(loadQuestionPolicy()).toEqual({ ok: true, policy: expect.anything() });
    const p = loadQuestionPolicy();
    expect(p.ok && p.policy.rules.map((r) => r.id)).toEqual([
      'coordinator-cell-pool-release', 'closed-hand-wip-release', 'stale-broken-hand-retire', 'subcell-open-delegated', 'human-only-crown-card-direct',
    ]);
    const raw = parseYaml(readFileSync(QUESTION_POLICY_FILE, 'utf8')) as { rules?: unknown[] };
    expect((raw.rules ?? []).length).toBe(5);
    expect(questionPolicyFrom({ version: 2 })).toBeNull();
    expect(questionPolicyFrom({ version: 1, targets: ['OP'], rules: [] })).toBeNull();
  });
});

describe('5-form gate — same five synthetic questions, 5 delivered to the COS batch', () => {
  test('each question hits its rule: policy-batch move, re-addressed to COS (forwarded-from:OP), door + owner in the note', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'qpg-five-')); roots.push(dir);
    let enforced = 0;
    for (const q of FIVE) {
      const e = env({ body: q.body, refs: q.refs });
      const moves = await routeAtEntrance(e, opts(dir));
      const move = moves.find((m) => m.kind === 'policy-batch');
      expect(move?.rule).toBe(q.rule);
      expect(e.to).toBe('COS');
      expect(e.refs).toContain('forwarded-from:OP');
      expect(e.refs).toContain(`policy-answer:${q.rule}`);
      expect(move?.note).toContain(q.rule);
      enforced += move ? 1 : 0;
    }
    expect(enforced).toBe(5);
    const p = (loadQuestionPolicy() as { ok: true; policy: QuestionPolicy }).policy;
    for (const q of FIVE) {
      const e = env({ body: q.body, refs: q.refs });
      const v = questionPolicyVerdict(p, e);
      // the body alone (no producer ref) matches nothing
      expect(questionPolicyVerdict(p, env({ body: q.body, refs: [q.refs[0]!] })).action).toBe('gap');
      expect(v.action).toBe('enforce');
      if (v.action === 'enforce') {
        expect(v.rule.id).toBe(q.rule);
        expect(v.rule.enforceDoor).toContain('eln ');
        expect(v.rule.owner).not.toBe('');
        expect(questionPolicyNote(p, e, v)).toContain(v.rule.id);
      }
    }
  });

  test('the KPI ledger reads 5 enforced · 0 gaps for the five hits', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'qpg-kpi-')); roots.push(dir);
    const p = (loadQuestionPolicy() as { ok: true; policy: QuestionPolicy }).policy;
    for (const q of FIVE) await routeAtEntrance(env({ body: q.body, refs: q.refs }), opts(dir));
    const k = readQuestionKpi(dir, p);
    expect(k.enforced).toBe(5);
    expect(k.gaps).toBe(0);
    for (const q of FIVE) expect(k.byRule[q.rule]).toBe(1);
  });

  test('an unmatched question still goes out as addressed with the gap ref and one gap event (fail-closed)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'qpg-gap-')); roots.push(dir);
    const p = (loadQuestionPolicy() as { ok: true; policy: QuestionPolicy }).policy;
    const e = env({ body: '디스크 정리를 지금 해도 될까요?', refs: [] });
    const moves = await routeAtEntrance(e, opts(dir));
    expect(moves.some((m) => m.kind === 'policy-batch')).toBe(false);
    expect(e.refs).toContain('policy-gap:unmatched');
    const k = readQuestionKpi(dir, p);
    expect(k.enforced).toBe(0);
    expect(k.gaps).toBe(1);
    const gaps = readFileSync(join(dir, p.gap.ledger), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    expect(gaps.length).toBe(1);
  });

  test('a refused table is fail-closed: the question goes out + one policy-hole event, nothing enforced', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'qpg-invalid-')); roots.push(dir);
    const bad = join(dir, 'broken.yaml');
    writeFileSync(bad, 'version: 1\nrules: [{id: x}\n', 'utf8');
    const e = env({ body: '풀로 공개할까요?' });
    const moves = await routeAtEntrance(e, { classifyHand: null, cells: null, parentOf: null, upwardPolicy: null, upwardLadder: null, isLive: () => true, questionPolicy: loadQuestionPolicy(bad), questionLedgerDir: dir });
    expect(moves.some((m) => m.kind === 'policy-batch')).toBe(false);
    expect(moves.some((m) => m.kind === 'policy-gap')).toBe(true);
    expect(existsSync(join(dir, 'question-policy-gaps.jsonl'))).toBe(true);
  });
});
