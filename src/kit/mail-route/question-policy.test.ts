// QUESTION-TO-POLICY-GATE — evidence command `bun test ./src/kit/mail-route/question-policy.test.ts`.
// DONE-WHEN: the same five canonical synthetic questions (#263051 · TC contract #264886) aimed at OP → 0 sent · 5 enforced
// (one receipt each, with the rule's door and owner) · an uncovered question → sent + one «정책 구멍» event · an
// unreadable policy → sent (fail-open) · the 24h KPI «OP-bound questions with a policy hit» = 0 over an enforced-only
// ledger. The gate runs at the real sender entrance AND through both send layers (MsgPost tool · `msg post` CLI) with
// the shipped policy injected explicitly (bun test never reads the live table). Literal expectations (rule 11).
import { afterEach, describe, expect, test } from 'bun:test';
import { Command } from 'commander';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MsgStore } from '../../msg/msg-store.js';
import { dispatchMsgPost } from '../../skills/tools/ops-ledger.js';
import { registerMsgCommands } from '../../cli/msg-cli.js';
import { routeAtEntrance, type EntranceEnvelope } from './entrance.js';
import {
  defaultQuestionPolicyLoad, loadQuestionPolicy, policyHitQuestionsSent, questionPolicyFrom, questionPolicyVerdict, readQuestionKpi,
  type QuestionPolicy, type QuestionPolicyLoad,
} from './question-policy.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = (p: string): string => { const d = mkdtempSync(join(tmpdir(), p)); dirs.push(d); return d; };

const SHIPPED = loadQuestionPolicy();
const policy: QuestionPolicy = SHIPPED.ok ? SHIPPED.policy : questionPolicyFrom({ version: 1, targets: ['OP'], rules: [{ id: 'x', enforce_door: 'x', owner: 'X', match: { refs_any: ['x'] } }] })!;

const env = (over: Partial<EntranceEnvelope>): EntranceEnvelope => ({ from: 'HAND-20', to: 'OP', body: 'x', ...over }) as EntranceEnvelope;
const gateOpts = (ledgerDir: string | null, load: QuestionPolicyLoad | null = SHIPPED) => ({
  classifyHand: null, cells: null, parentOf: null, upwardPolicy: null, upwardLadder: null, isLive: () => true,
  questionPolicy: load, questionLedgerDir: ledgerDir,
});

const DOOR_POOL = 'eln work who <칸> · eln release checklist status --owner <자리>';
const DOOR_WIP = '주인에게 1회 통보 → 30분 무응답 보존 사본(가지 push/diff+SHA) 후 인수 · eln work answer <칸> --release 로 반환';
const DOOR_RETIRE = '빌드 age 원천: eln self health installed SHA·판 나이 · 빌드 설치 age·미사용 임계 → pool 은퇴 표시+칸 반환';
const DOOR_SUBCELL = 'eln release checklist add <id> <title>';
const DOOR_CROWN = 'eln decisions raise --category <secret|security|money|irreversible> (CROWN 카드 직행 · OP 경유 금지)';

/** The five canonical shapes: [rule id · category · door · executor (HAND-20 = the asker itself) · body]. */
const FIVE: ReadonlyArray<readonly [string, string, string, string, string]> = [
  ['coordinator-cell-pool-release', 'auto_rule', DOOR_POOL, 'HAND-20', 'TC 가 OP 코드 칸을 소유로 묶고 있고 풀 READY 0 이다 — 풀로 공개할까요?'],
  ['closed-hand-wip-release', 'auto_rule', DOOR_WIP, 'CELL-OWNER', '닫힌 손 HAND-13 세션의 WIP 칸 반납 후 승계해도 될까요?'],
  ['stale-broken-hand-retire', 'auto_rule', DOOR_RETIRE, 'RUN-DOCTOR', '옛 빌드 pane 신원 불일치 손이 읽기 전용으로 갇혔다 — 은퇴시킬까요?'],
  ['subcell-open-delegated', 'delegated_authority', DOOR_SUBCELL, 'HAND-20', '선행 하위 칸이 없어서 막혔다 — 칸 개설해 주세요'],
  ['human-only-crown-card-direct', 'human_only', DOOR_CROWN, 'CROWN', 'SSH 키 설정을 올릴지 미룰지 OP 에 물어봐야 할까요? 사람 몫이다'],
];
const GAP_BODY = '온콜 손 교대 시각을 09:00 로 바꿔도 될까요? 질문';

const receipts = (dir: string): Array<Record<string, unknown>> => {
  const f = join(dir, 'question-policy-events.jsonl');
  return existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>) : [];
};

describe('policy table', () => {
  test('the shipped five-shape table parses — 3 auto rules · 1 delegated · 1 human-only, door + owner each', () => {
    expect(SHIPPED.ok).toBe(true);
    expect(policy.rules.map((r) => [r.id, r.category, r.enforceDoor, r.owner])).toEqual([
      ['coordinator-cell-pool-release', 'auto_rule', DOOR_POOL, 'ASKER'],
      ['closed-hand-wip-release', 'auto_rule', DOOR_WIP, 'CELL-OWNER'],
      ['stale-broken-hand-retire', 'auto_rule', DOOR_RETIRE, 'RUN-DOCTOR'],
      ['subcell-open-delegated', 'delegated_authority', DOOR_SUBCELL, 'HAND'],
      ['human-only-crown-card-direct', 'human_only', DOOR_CROWN, 'CROWN'],
    ]);
    expect([...policy.targets]).toEqual(['OP', 'CROWN', 'CEO', 'HUMAN']);
    expect([...policy.askerOwners]).toEqual(['ASKER', 'HAND']);
  });
  test('default load: off under bun test unless a test injects it', () => {
    expect(defaultQuestionPolicyLoad(undefined)).toBeNull();
    expect(defaultQuestionPolicyLoad(null)).toBeNull();
  });
});

describe('entrance — the five canonical questions → 0 sent · 5 enforcement receipts', () => {
  test('each shape: one policy-enforce move, envelope untouched, one receipt with its door/owner, one KPI line', async () => {
    const dir = tmp('qpg-five-');
    const table: string[] = [];
    for (const [ruleId, category, door, executor, body] of FIVE) {
      const e = env({ body });
      const moves = await routeAtEntrance(e, gateOpts(dir));
      expect(moves.map((m) => [m.kind, m.rule, m.door, m.owner])).toEqual([['policy-enforce', ruleId, door, executor]]);
      expect([e.from, e.to, e.body]).toEqual(['HAND-20', 'OP', body]); // no mail row is forged in anyone's name
      const r = receipts(dir).at(-1)!;
      expect([r.event, r.rule, r.category, r.door, r.executor, r.asker, r.addressed, r.question, r.id]).toEqual(['policy-enforce', ruleId, category, door, executor, 'HAND-20', 'OP', body, moves[0]!.receipt]);
      table.push(`${ruleId} → ${door} → ${executor}`);
    }
    expect(table.length).toBe(5);
    expect(receipts(dir).length).toBe(5);
    const k = readQuestionKpi(dir, policy);
    expect([k.enforced, k.gaps, k.policyHitSent, k.hitRate]).toEqual([5, 0, 0, 1]);
    expect(k.byRule).toEqual({ 'coordinator-cell-pool-release': 1, 'closed-hand-wip-release': 1, 'stale-broken-hand-retire': 1, 'subcell-open-delegated': 1, 'human-only-crown-card-direct': 1 });
  });

  test('a ✋ to OP with a policy answer is enforced too (✋/착지 KPI)', async () => {
    const dir = tmp('qpg-hand-');
    const moves = await routeAtEntrance(env({ body: `✋ ${FIVE[3]![4]}`, replyTo: 7 }), gateOpts(dir));
    expect(moves.map((m) => m.kind)).toEqual(['policy-enforce']);
    const k = readQuestionKpi(dir, policy);
    expect([k.handRaises, k.handRaisesEnforced]).toEqual([1, 1]);
  });
});

describe('send layers — nothing stored for the five, the gap goes out', () => {
  test('MsgPost tool: 5 questions → 0 mail rows · 5 receipts; the uncovered question → 1 row + 1 gap event', async () => {
    const dir = tmp('qpg-tool-');
    const db = join(dir, 'messages.db');
    const deps = { openStore: () => new MsgStore(db), questionPolicy: SHIPPED, questionLedgerDir: dir };
    for (const [ruleId, , door, executor, body] of FIVE) {
      const res = await dispatchMsgPost({ from: 'HAND-20', to: 'OP', body }, deps);
      expect(res.message).toBeUndefined();
      expect(res.policyEnforced).toEqual({ rule: ruleId, door, owner: executor, receipt: expect.stringMatching(/^qp-/) });
    }
    const probe = new MsgStore(db);
    expect(probe.listAfter(0).length).toBe(0);
    probe.close();
    expect(receipts(dir).length).toBe(5);

    const gap = await dispatchMsgPost({ from: 'HAND-20', to: 'OP', body: GAP_BODY }, deps);
    expect(gap.policyEnforced).toBeUndefined();
    expect(gap.message?.to).toBe('OP');
    expect(gap.message?.refs).toContain('policy-gap:unmatched');
    const gaps = readFileSync(join(dir, 'question-policy-gaps.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(gaps.map((g) => [g.event, g.from, g.to, g.queue])).toEqual([['policy-gap', 'HAND-20', 'OP', 'policy-gap-upstream']]);
    expect(receipts(dir).length).toBe(5);

    // DONE-WHEN KPI — 24h OP-bound questions with a policy hit, measured on the mail side: 0 (only the gap went out).
    const all = new MsgStore(db);
    const sent = all.listAfter(0);
    all.close();
    expect(sent.length).toBe(1);
    expect(policyHitQuestionsSent(policy, sent)).toEqual({ count: 0, byRule: {} });
    expect(readQuestionKpi(dir, policy).policyHitSent).toBe(0);
  });

  test('msg post CLI: the five questions store nothing and print the door; the gap is stored', async () => {
    const dir = tmp('qpg-cli-');
    const db = join(dir, 'messages.db');
    const stdout: string[] = [];
    const stderr: string[] = [];
    const program = new Command();
    registerMsgCommands(program, {
      openStore: () => new MsgStore(db),
      out: { log: (l) => stdout.push(l), error: (l) => stderr.push(l) },
      readStdin: async () => '', setExitCode: () => {}, registerLogSink: async () => undefined, sleep: async () => {},
      wake: async (address, msgId) => ({ wake: 'none', source: 'unresolved', address, msgId, result: 'skipped-test-universe' }),
      callerSeat: () => null, saveAckDigest: async () => {},
      questionPolicy: SHIPPED, questionLedgerDir: dir,
    });
    const post = (body: string) => program.parseAsync(['msg', 'post', '--no-coalesce', '--from', 'HAND-20', '--to', 'OP', '--kind', 'question', '--body', body], { from: 'user' });
    for (const [, , , , body] of FIVE) await post(body);
    const probe = new MsgStore(db);
    expect(probe.listAfter(0).length).toBe(0);
    probe.close();
    expect(stdout.filter((l) => l.startsWith('msg post: 발신 0건 — 정책 집행 ')).length).toBe(5);
    expect(stdout.some((l) => l.includes(DOOR_CROWN))).toBe(true);
    expect(receipts(dir).length).toBe(5);
    await post(GAP_BODY);
    const after = new MsgStore(db);
    const stored = after.listAfter(0);
    expect(stored.map((m) => m.to)).toEqual(['OP']);
    expect(stored[0]!.refs).toContain('policy-gap:unmatched');
    after.close();
  });
});

describe('fail-open — a question is never lost', () => {
  test('policy unreadable (parse failure) → sent as addressed + one policy-hole event, nothing enforced', async () => {
    const dir = tmp('qpg-bad-');
    const bad = join(dir, 'broken.yaml');
    writeFileSync(bad, 'version: 1\nrules: [{id: x}\n', 'utf8');
    const load = loadQuestionPolicy(bad);
    expect(load).toEqual({ ok: false, reason: 'invalid' });
    const db = join(dir, 'messages.db');
    const res = await dispatchMsgPost({ from: 'HAND-20', to: 'OP', body: FIVE[0]![4] }, { openStore: () => new MsgStore(db), questionPolicy: load, questionLedgerDir: dir });
    expect(res.policyEnforced).toBeUndefined();
    expect(res.message?.to).toBe('OP');
    const holes = readFileSync(join(dir, 'question-policy-gaps.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(holes.map((h) => [h.event, h.reason])).toEqual([['policy-hole', 'invalid-policy']]);
    expect(receipts(dir).length).toBe(0);
  });

  test('policy file missing → door off: sent as addressed, no ledger lines', async () => {
    const dir = tmp('qpg-missing-');
    const e = env({ body: FIVE[1]![4] });
    const moves = await routeAtEntrance(e, gateOpts(dir, loadQuestionPolicy(join(dir, 'nope.yaml'))));
    expect(moves).toEqual([]);
    expect(e.to).toBe('OP');
    expect(existsSync(join(dir, 'question-policy-kpi.jsonl'))).toBe(false);
  });

  test('a rule hit with no receipt ledger → fail-open: sent as addressed with a policy-failopen move', async () => {
    const dir = tmp('qpg-noledger-');
    const db = join(dir, 'messages.db');
    const res = await dispatchMsgPost({ from: 'HAND-20', to: 'OP', body: FIVE[2]![4] }, { openStore: () => new MsgStore(db), questionPolicy: SHIPPED, questionLedgerDir: null });
    expect(res.policyEnforced).toBeUndefined();
    expect(res.message?.to).toBe('OP');
    // the leak is visible on the mail side KPI (the gate should have enforced it)
    expect(policyHitQuestionsSent(policy, [res.message!])).toEqual({ count: 1, byRule: { 'stale-broken-hand-retire': 1 } });
  });

  test('a receipt ledger that refuses writes (a file in place of the dir) → fail-open: sent as addressed', async () => {
    const dir = tmp('qpg-refuse-');
    const blocker = join(dir, 'ledger-is-a-file');
    writeFileSync(blocker, 'x', 'utf8');
    const e = env({ body: FIVE[0]![4] });
    const moves = await routeAtEntrance(e, gateOpts(blocker));
    expect(moves.map((m) => [m.kind, m.rule])).toEqual([['policy-failopen', 'coordinator-cell-pool-release']]);
    expect([e.from, e.to]).toEqual(['HAND-20', 'OP']);
  });
});

describe('24h KPI', () => {
  test('a ledger of only enforced questions → 0 policy-hit OP-bound sends; rows outside 24h are not counted', () => {
    const dir = tmp('qpg-kpi-');
    const now = Date.parse('2026-12-02T12:00:00.000Z');
    const lines = [
      ...FIVE.map(([rule], i) => ({ at: new Date(now - (i + 1) * 3_600_000).toISOString(), action: 'enforce', rule, from: 'HAND-20', to: 'OP' })),
      { at: new Date(now - 25 * 3_600_000).toISOString(), action: 'enforce-failopen', rule: 'closed-hand-wip-release', from: 'HAND-20', to: 'OP' },
    ];
    writeFileSync(join(dir, 'question-policy-kpi.jsonl'), `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`, 'utf8');
    const k = readQuestionKpi(dir, policy, now);
    expect([k.windowHours, k.enforced, k.gaps, k.policyHitSent, k.hitRate]).toEqual([24, 5, 0, 0, 1]);
    // the same window, mail side: a sent question that a rule answers is a leak (1) · one older than 24h is not counted
    const leak = { from: 'HAND-20', to: 'OP', body: FIVE[4]![4], createdAt: new Date(now - 3_600_000).toISOString() };
    const old = { ...leak, createdAt: new Date(now - 30 * 3_600_000).toISOString() };
    expect(policyHitQuestionsSent(policy, [old], now)).toEqual({ count: 0, byRule: {} });
    expect(policyHitQuestionsSent(policy, [leak, old], now)).toEqual({ count: 1, byRule: { 'human-only-crown-card-direct': 1 } });
  });
});

describe('the gate never touches these', () => {
  test('a reply, the CROWN/CEO sender, a non-guarded target, a status line, the door off', async () => {
    const dir = tmp('qpg-pass-');
    const cases: EntranceEnvelope[] = [
      env({ body: FIVE[0]![4], replyTo: 41 }),
      env({ from: 'CROWN', body: FIVE[0]![4] }),
      env({ from: 'CEO', body: FIVE[1]![4] }),
      env({ to: 'TC', body: FIVE[2]![4] }),
      env({ body: '풀 상태 공유 — 진행 3/5', kind: 'status' }),
    ];
    for (const e of cases) expect((await routeAtEntrance(e, gateOpts(dir))).filter((m) => m.kind.startsWith('policy-'))).toEqual([]);
    for (const [, , , , body] of FIVE) expect(await routeAtEntrance(env({ body }), gateOpts(dir, null))).toEqual([]);
    expect(receipts(dir).length).toBe(0);
  });
  test('pure verdict mirrors the entrance', () => {
    for (const [ruleId, , , , body] of FIVE) {
      const v = questionPolicyVerdict(policy, { from: 'HAND-20', to: 'OP', body });
      expect(v.action === 'enforce' ? v.rule.id : v.action).toBe(ruleId);
    }
    expect(questionPolicyVerdict(policy, { from: 'HAND-20', to: 'OP', body: GAP_BODY }).action).toBe('gap');
  });
});
