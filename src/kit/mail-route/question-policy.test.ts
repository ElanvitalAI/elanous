// QUESTION-TO-POLICY-GATE ⊕ QUESTION-GATE-NO-DROP — evidence command `bun test ./src/kit/mail-route/question-policy.test.ts`.
// DONE-WHEN (CROWN 12-03 13:3x «COS 가 잘 필터링해서 전달 · 나머지도 30분 단위로 · 긴급 제외 · 무작정 수 제한 금지»):
//   · the 12-03 13:2x incident — a CLAUDE-OP p0 decision relay to OP whose body reads «OP … 잡고 … 풀» — is STORED to OP;
//   · a kind=question with a rule's structured ref is STORED in the COS batch (forwarded-from:OP · door-tier:important ·
//     policy-answer:<rule>) with the policy answer appended — never 0건;
//   · urgent / crown / decision / alert / human / proxy lane go straight as addressed;
//   · no body regex remains: the parsed rules carry no regex field, and a body full of the old trigger words matches nothing.
// The shipped policy is injected explicitly (bun test never reads the live table). Literal expectations (rule 11).
import { afterEach, describe, expect, test } from 'bun:test';
import { Command } from 'commander';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios as handT1Scenarios } from '../../ux-sim/sim-world/supervisors/qa-up-mail-question-hand-t1-tc-581016.js';
import { MsgStore } from '../../msg/msg-store.js';
import { dispatchMsgPost } from '../../skills/tools/ops-ledger.js';
import { registerMsgCommands } from '../../cli/msg-cli.js';
import type { JevRequest, JevResponse } from '../../decide/jev.js';
import { readJevSites } from '../jev-decide/index.js';
import { routeAtEntrance, type EntranceEnvelope } from './entrance.js';
import {
  defaultQuestionPolicyLoad, loadQuestionPolicy, policyHitQuestionsSent, questionPolicyFrom, questionPolicyVerdict, readQuestionKpi,
  type QuestionPolicy, type QuestionPolicyLoad,
} from './question-policy.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = (p: string): string => { const d = mkdtempSync(join(tmpdir(), p)); dirs.push(d); return d; };

const SHIPPED = loadQuestionPolicy();
const policy: QuestionPolicy = SHIPPED.ok ? SHIPPED.policy : questionPolicyFrom({ version: 1, targets: ['OP'], batch: { to: 'COS', tier: 'important' }, rules: [{ id: 'x', enforce_door: 'x', owner: 'X', match: { refs_any: ['x'] } }] })!;

const env = (over: Partial<EntranceEnvelope>): EntranceEnvelope => ({ from: 'HAND-20', to: 'OP', body: 'x', kind: 'question', ...over }) as EntranceEnvelope;
const gateOpts = (ledgerDir: string | null, load: QuestionPolicyLoad | null = SHIPPED) => ({
  classifyHand: null, cells: null, parentOf: null, upwardPolicy: null, upwardLadder: null, isLive: () => true,
  questionPolicy: load, questionLedgerDir: ledgerDir,
});

const DOOR_POOL = 'eln work who <칸> · eln release checklist status --owner <자리>';
const DOOR_WIP = '주인에게 1회 통보 → 30분 무응답 보존 사본(가지 push/diff+SHA) 후 인수 · eln work answer <칸> --release 로 반환';
const DOOR_RETIRE = '빌드 age 원천: eln self health installed SHA·판 나이 · 빌드 설치 age·미사용 임계 → pool 은퇴 표시+칸 반환';
const DOOR_SUBCELL = 'eln release checklist add <id> <title>';
const DOOR_CROWN = 'eln decisions raise --category <secret|security|money|irreversible> (CROWN 카드 직행 · OP 경유 금지)';

/** The five canonical shapes: [rule id · category · door · executor (HAND-20 = the asker itself) · the producer's ref]. */
const FIVE: ReadonlyArray<readonly [string, string, string, string, string]> = [
  ['coordinator-cell-pool-release', 'auto_rule', DOOR_POOL, 'HAND-20', 'cause:coordinator-owned-pool-empty'],
  ['closed-hand-wip-release', 'auto_rule', DOOR_WIP, 'CELL-OWNER', 'cause:closed-hand-wip'],
  ['stale-broken-hand-retire', 'auto_rule', DOOR_RETIRE, 'RUN-DOCTOR', 'cause:stale-build-hand'],
  ['subcell-open-delegated', 'delegated_authority', DOOR_SUBCELL, 'HAND-20', 'cause:missing-subcell'],
  ['human-only-crown-card-direct', 'human_only', DOOR_CROWN, 'CROWN', 'policy-shape:human-only-crown-card-direct'],
];
/** The 12-03 13:2x incident body (the old body regexes fired coordinator-cell-pool-release on it). */
const INCIDENT_BODY = '[CROWN 결정 묶음 12-03] OP 가 TC 코드 칸을 잡고 있어 풀 READY 0 — 풀어 공개할지 결정 · 조율자 소유 칸 정리';
const GAP_BODY = '온콜 손 교대 시각을 09:00 로 바꿔도 될까요';

const receipts = (dir: string): Array<Record<string, unknown>> => {
  const f = join(dir, 'question-policy-events.jsonl');
  return existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>) : [];
};

describe('policy table — structured only', () => {
  test('the shipped five-shape table parses — door + owner each · batch to COS (important)', () => {
    expect(SHIPPED.ok).toBe(true);
    expect(policy.rules.map((r) => [r.id, r.category, r.enforceDoor, r.owner])).toEqual([
      ['coordinator-cell-pool-release', 'auto_rule', DOOR_POOL, 'ASKER'],
      ['closed-hand-wip-release', 'auto_rule', DOOR_WIP, 'CELL-OWNER'],
      ['stale-broken-hand-retire', 'auto_rule', DOOR_RETIRE, 'RUN-DOCTOR'],
      ['subcell-open-delegated', 'delegated_authority', DOOR_SUBCELL, 'HAND'],
      ['human-only-crown-card-direct', 'human_only', DOOR_CROWN, 'CROWN'],
    ]);
    expect([...policy.targets]).toEqual(['OP', 'CROWN', 'CEO', 'HUMAN']);
    expect(policy.batch).toEqual({ to: 'COS', tier: 'important', answerRefPrefix: 'policy-answer:' });
    expect([...policy.questionKinds]).toEqual(['question', 'request', 'hand-raise', 'hand_raise']);
    expect([...policy.bypass.kinds]).toEqual(['decision', 'alert', 'incident', 'urgent']);
    expect(policy.bypass.priorityMin).toBe(1);
  });

  test('no regex path remains: no rule carries a regex field, the YAML has no any_groups, a regex-only rule is not loaded', () => {
    for (const r of policy.rules) {
      expect(Object.keys(r).sort()).toEqual(['bypassTargets', 'category', 'enforceDoor', 'id', 'owner', 'refsAny', 'rule', 'secondaryOwner', 'title']);
      expect(Object.values(r).some((v) => v instanceof RegExp || (Array.isArray(v) && v.some((x) => x instanceof RegExp || Array.isArray(x))))).toBe(false);
    }
    expect(readFileSync(join(import.meta.dir, '../../../graphs/policies/question-routing.yaml'), 'utf8').includes('any_groups')).toBe(false);
    const regexOnly = questionPolicyFrom({ version: 1, targets: ['OP'], question_kinds: ['question'], batch: { to: 'COS', tier: 'important' },
      rules: [{ id: 'old', enforce_door: 'd', owner: 'ASKER', match: { any_groups: [{ all: ['(OP).*(잡고)', '(풀)'] }] } }, { id: 'kept', enforce_door: 'd', owner: 'ASKER', match: { refs_any: ['cause:kept'] } }] });
    expect(regexOnly?.rules.map((r) => r.id)).toEqual(['kept']);
  });

  test('a body full of the old trigger words matches no rule (a kind=question with no ref is a gap, not a hit)', () => {
    expect(questionPolicyVerdict(policy, { from: 'HAND-20', to: 'OP', kind: 'question', body: INCIDENT_BODY })).toEqual({ action: 'gap', why: 'no rule' });
    expect(questionPolicyVerdict(policy, { from: 'HAND-20', to: 'OP', kind: 'info', body: `${INCIDENT_BODY} 풀어주세요?` })).toEqual({ action: 'pass', why: 'not a question' });
  });

  test('a table without a batch seat is refused (the gate is off — a rule hit never has «nowhere» to go)', () => {
    expect(questionPolicyFrom({ version: 1, targets: ['OP'], rules: [{ id: 'x', enforce_door: 'x', owner: 'X', match: { refs_any: ['x'] } }] })).toBeNull();
  });

  test('default load: off under bun test unless a test injects it', () => {
    expect(defaultQuestionPolicyLoad(undefined)).toBeNull();
    expect(defaultQuestionPolicyLoad(null)).toBeNull();
  });
});

describe('the 12-03 incident — a decision relay is delivered', () => {
  test('MsgPost tool: CLAUDE-OP · kind decision · p0 body «OP … 잡고 … 풀» → stored to OP, no policy move, no receipt', async () => {
    const dir = tmp('qpg-incident-');
    const db = join(dir, 'messages.db');
    const res = await dispatchMsgPost({ from: 'CLAUDE-OP', to: 'OP', kind: 'decision', body: INCIDENT_BODY }, { openStore: () => new MsgStore(db), questionPolicy: SHIPPED, questionLedgerDir: dir });
    expect(res.policyBatched).toBeUndefined();
    expect(res.message?.to).toBe('OP');
    expect(res.message?.body).toBe(INCIDENT_BODY);
    expect(receipts(dir).length).toBe(0);
  });

  test('msg post CLI: the exact incident flags store one row to OP and never print «발신 0건»', async () => {
    const dir = tmp('qpg-incident-cli-');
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
    await program.parseAsync(['msg', 'post', '--no-coalesce', '--from', 'CLAUDE-OP', '--to', 'OP', '--kind', 'decision', '--priority', 'p0', '--body', INCIDENT_BODY], { from: 'user' });
    const probe = new MsgStore(db);
    const rows = probe.listAfter(0);
    probe.close();
    expect(rows.map((m) => [m.from, m.to, m.kind, m.body])).toEqual([['CLAUDE-OP', 'OP', 'decision', INCIDENT_BODY]]);
    expect([...stdout, ...stderr].some((l) => l.includes('발신 0건'))).toBe(false);
    expect(receipts(dir).length).toBe(0);
  });
});

describe('a rule hit is batched to COS with the answer — never dropped', () => {
  test('entrance: each shape → one policy-batch move, envelope re-addressed to COS, answer appended, one receipt', async () => {
    const dir = tmp('qpg-five-');
    for (const [ruleId, category, door, executor, ref] of FIVE) {
      const e = env({ body: `질문 ${ruleId}`, refs: [ref] });
      const moves = await routeAtEntrance(e, gateOpts(dir));
      expect(moves.map((m) => [m.kind, m.to, m.into, m.rule, m.door, m.owner])).toEqual([['policy-batch', 'OP', 'COS', ruleId, door, executor]]);
      const receiptId = moves[0]!.receipt!;
      expect(receiptId.startsWith('qp-')).toBe(true);
      expect([e.from, e.to]).toEqual(['HAND-20', 'COS']);
      expect(e.refs).toEqual([ref, 'forwarded-from:OP', 'door-tier:important', `policy-answer:${ruleId}`, `policy-enforce:${receiptId}`]);
      const rule = policy.rules.find((r) => r.id === ruleId)!;
      expect(e.body).toBe(`질문 ${ruleId}\n\n[정책 답 · ${ruleId}] ${rule.rule} · 문: ${door} · 집행 ${executor}`);
      const r = receipts(dir).at(-1)!;
      expect([r.event, r.rule, r.category, r.door, r.executor, r.asker, r.addressed, r.batchedTo, r.id]).toEqual(['policy-enforce', ruleId, category, door, executor, 'HAND-20', 'OP', 'COS', receiptId]);
    }
    expect(receipts(dir).length).toBe(5);
    const k = readQuestionKpi(dir, policy);
    expect([k.enforced, k.gaps, k.policyHitSent, k.hitRate]).toEqual([5, 0, 0, 1]);
  });

  test('msg post CLI: a kind=question with a matching ref → stored in COS, the policy answer is printed', async () => {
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
    await program.parseAsync(['msg', 'post', '--no-coalesce', '--from', 'HAND-20', '--to', 'OP', '--kind', 'question', '--ref', 'cause:human-only', '--body', 'SSH 키 설정 어디로'], { from: 'user' });
    const probe = new MsgStore(db);
    const rows = probe.listAfter(0);
    probe.close();
    expect(rows.map((m) => m.to)).toEqual(['COS']);
    expect(rows[0]!.refs).toContain('forwarded-from:OP');
    expect(rows[0]!.refs).toContain('policy-answer:human-only-crown-card-direct');
    expect(stderr.some((l) => l.includes(DOOR_CROWN) && l.includes('COS 묶음'))).toBe(true);
    expect([...stdout, ...stderr].some((l) => l.includes('발신 0건'))).toBe(false);
  });

  test('no receipt ledger (null dir) → still batched to COS (the mail row is the record)', async () => {
    const e = env({ refs: ['cause:stale-build-hand'] });
    const moves = await routeAtEntrance(e, gateOpts(null));
    expect(moves.map((m) => [m.kind, m.into, m.receipt])).toEqual([['policy-batch', 'COS', undefined]]);
    expect(e.to).toBe('COS');
    expect(e.refs).toEqual(['cause:stale-build-hand', 'forwarded-from:OP', 'door-tier:important', 'policy-answer:stale-broken-hand-retire']);
  });

  test('a ✋ (kind hand-raise) with a policy ref is batched even as a reply (✋/착지 KPI)', async () => {
    const dir = tmp('qpg-hand-');
    const e = env({ kind: 'hand-raise', refs: ['cause:missing-subcell'], replyTo: 7 });
    const moves = await routeAtEntrance(e, gateOpts(dir));
    expect(moves.map((m) => [m.kind, m.into])).toEqual([['policy-batch', 'COS']]);
    const k = readQuestionKpi(dir, policy);
    expect([k.handRaises, k.handRaisesEnforced]).toEqual([1, 1]);
  });

  test('an info post with an auto-rule ref is delivered intact and counted as a prevented false positive', async () => {
    const dir = tmp('qpg-auto-rule-kind-');
    const e = env({ kind: 'info', body: INCIDENT_BODY, refs: ['policy-shape:coordinator-cell-pool-release'] });
    const original = { ...e };
    expect(await routeAtEntrance(e, gateOpts(dir))).toEqual([]);
    expect(e).toEqual(original);
    expect(readQuestionKpi(dir, policy)).toMatchObject({
      enforced: 0, gaps: 0, autoRuleFalsePositives: 0, autoRuleFalsePositivesPrevented: 1,
    });
  });
});

describe('bypass — straight as addressed, never batched', () => {
  const REF = 'cause:coordinator-owned-pool-empty';
  const cases: ReadonlyArray<readonly [string, Partial<EntranceEnvelope>]> = [
    ['urgent p0', { priority: 1 }],
    ['urgent', { priority: 2 }],
    ['crown directive field', { crownDirective: '1203-13' }],
    ['crown directive ref', { refs: [REF, 'crown-directive:4412'] }],
    ['kind decision', { kind: 'decision' }],
    ['kind alert', { kind: 'alert' }],
    ['intent decision', { kind: 'question', intent: 'decision' }],
    ['human origin', { origin: { kind: 'human' } }],
    ['crown-delegated origin', { origin: { kind: 'agent', delegatedByCrown: true } }],
    ['proxy lane', { from: 'CLAUDE-OP' }],
    ['CEO sender', { from: 'CEO' }],
  ];
  for (const [name, over] of cases) {
    test(name, async () => {
      const dir = tmp('qpg-bypass-');
      const e = env({ refs: [REF], ...over });
      const moves = await routeAtEntrance(e, gateOpts(dir));
      expect(moves.filter((m) => m.kind.startsWith('policy-'))).toEqual([]);
      expect(e.to).toBe('OP');
      expect(receipts(dir).length).toBe(0);
    });
  }
});

describe('gap and fail-open — a question is never lost', () => {
  test('a kind=question with no rule ref → sent as addressed + one «정책 구멍» event', async () => {
    const dir = tmp('qpg-gap-');
    const db = join(dir, 'messages.db');
    const gap = await dispatchMsgPost({ from: 'HAND-20', to: 'OP', kind: 'question', body: GAP_BODY }, { openStore: () => new MsgStore(db), questionPolicy: SHIPPED, questionLedgerDir: dir });
    expect(gap.policyBatched).toBeUndefined();
    expect(gap.message?.to).toBe('OP');
    expect(gap.message?.refs).toContain('policy-gap:unmatched');
    const gaps = readFileSync(join(dir, 'question-policy-gaps.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(gaps.map((g) => [g.event, g.from, g.to, g.queue])).toEqual([['policy-gap', 'HAND-20', 'OP', 'policy-gap-upstream']]);
  });

  test('policy unreadable (parse failure) → sent as addressed + one policy-hole event', async () => {
    const dir = tmp('qpg-bad-');
    const bad = join(dir, 'broken.yaml');
    writeFileSync(bad, 'version: 1\nrules: [{id: x}\n', 'utf8');
    const load = loadQuestionPolicy(bad);
    expect(load).toEqual({ ok: false, reason: 'invalid' });
    const db = join(dir, 'messages.db');
    const res = await dispatchMsgPost({ from: 'HAND-20', to: 'OP', kind: 'question', body: GAP_BODY }, { openStore: () => new MsgStore(db), questionPolicy: load, questionLedgerDir: dir });
    expect(res.message?.to).toBe('OP');
    const holes = readFileSync(join(dir, 'question-policy-gaps.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(holes.map((h) => [h.event, h.reason])).toEqual([['policy-hole', 'invalid-policy']]);
  });

  test('policy file missing → door off: sent as addressed, no ledger lines', async () => {
    const dir = tmp('qpg-missing-');
    const e = env({ refs: ['cause:closed-hand-wip'] });
    const moves = await routeAtEntrance(e, gateOpts(dir, loadQuestionPolicy(join(dir, 'nope.yaml'))));
    expect(moves).toEqual([]);
    expect(e.to).toBe('OP');
    expect(existsSync(join(dir, 'question-policy-kpi.jsonl'))).toBe(false);
  });

  test('the gate never touches: a reply, a non-guarded target, a status line, the door off', async () => {
    const dir = tmp('qpg-pass-');
    const cases: EntranceEnvelope[] = [
      env({ refs: ['cause:closed-hand-wip'], replyTo: 41 }),
      env({ to: 'TC', refs: ['cause:closed-hand-wip'] }),
      env({ kind: 'status', refs: ['cause:closed-hand-wip'] }),
    ];
    for (const e of cases) expect((await routeAtEntrance(e, gateOpts(dir))).filter((m) => m.kind.startsWith('policy-'))).toEqual([]);
    expect(await routeAtEntrance(env({ refs: ['cause:closed-hand-wip'] }), gateOpts(dir, null))).toEqual([]);
    expect(receipts(dir).length).toBe(0);
  });
});

describe('24h KPI', () => {
  test('mail side: a question stored straight to OP that a rule answers is a leak · the COS-batched row is not', () => {
    const now = Date.parse('2026-12-03T12:00:00.000Z');
    const at = new Date(now - 3_600_000).toISOString();
    const leak = { from: 'HAND-20', to: 'OP', kind: 'question', body: 'q', refs: ['cause:human-only'], createdAt: at };
    const batched = { ...leak, to: 'COS', refs: ['cause:human-only', 'forwarded-from:OP', 'door-tier:important'] };
    const old = { ...leak, createdAt: new Date(now - 30 * 3_600_000).toISOString() };
    expect(policyHitQuestionsSent(policy, [batched, old], now)).toEqual({ count: 0, byRule: {} });
    expect(policyHitQuestionsSent(policy, [leak, batched, old], now)).toEqual({ count: 1, byRule: { 'human-only-crown-card-direct': 1 } });
  });
});

// CROWN 12-03 15:5x «본문 정규식 제거 → jev 결정 모델로» — the «정책 구멍» path asks Jev (fake transport · literal answers).
describe('Jev on the «정책 구멍» path — chooses COS batch vs delivery, never drops', () => {
  const SITES = readJevSites();
  const shortTable = { ...SITES, sites: { ...SITES.sites, 'question-gate.classify': { ...SITES.sites['question-gate.classify']!, timeoutMs: 60 } } };
  const asked: Array<{ state: unknown; criteria: string[] }> = [];
  const fake = (rule: Record<string, number>) => ({
    table: shortTable,
    transport: async (req: JevRequest) => {
      asked.push({ state: req.state, criteria: Object.keys((req.questions.rule?.criteria ?? {}) as Record<string, string>) });
      const response: JevResponse = { model: 'fake-jev', answers: { rule: { type: 'choice', probabilities: rule } } };
      return response;
    },
  });
  const QUESTION = '닫힌 손 HAND-13 이 C-9 를 쥔 채 꺼졌습니다. 어떻게 할까요?';

  test('the site row is in jev-sites.yaml: hq-seat · 5 s · threshold 0.7 · maxBodyChars 600', () => {
    const s = SITES.sites['question-gate.classify']!;
    expect([s.usageSite, s.audience, s.timeoutMs, s.threshold, s.params.maxBodyChars, s.params.fallback]).toEqual(['question-gate.classify', 'hq-seat', 5000, 0.7, 600, 'deliver']);
  });

  test('Jev picks a rule (p 0.86) → COS batch with that rule answer, policy-via:jev, KPI via jev', async () => {
    const dir = tmp('qpg-jev-rule-');
    asked.length = 0;
    const e = env({ body: QUESTION });
    const moves = await routeAtEntrance(e, { ...gateOpts(dir), questionJev: fake({ 'closed-hand-wip-release': 0.86, 'not-a-policy-question': 0.1 }) });
    expect(moves.map((m) => [m.kind, m.into, m.rule, m.door, m.owner])).toEqual([['policy-batch', 'COS', 'closed-hand-wip-release', DOOR_WIP, 'CELL-OWNER']]);
    expect(e.to).toBe('COS');
    expect(e.refs).toEqual(['forwarded-from:OP', 'door-tier:important', 'policy-answer:closed-hand-wip-release', 'policy-via:jev', `policy-enforce:${moves[0]!.receipt}`]);
    expect(e.body.startsWith(`${QUESTION}\n\n[정책 답 · closed-hand-wip-release] `)).toBe(true);
    expect(moves[0]!.note.includes('Jev 판정 p=0.86')).toBe(true);
    expect(asked[0]!.criteria).toEqual(['coordinator-cell-pool-release', 'closed-hand-wip-release', 'stale-broken-hand-retire', 'subcell-open-delegated', 'human-only-crown-card-direct', 'not-a-policy-question']);
    const kpi = readFileSync(join(dir, 'question-policy-kpi.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(kpi.map((k) => [k.action, k.rule, k.via, k.jev, k.word])).toEqual([['enforce', 'closed-hand-wip-release', 'jev', 'rule', 'closed-hand-wip-release']]);
  });

  test('Jev says not-a-policy-question → delivered to OP + gap event recording the Jev answer', async () => {
    const dir = tmp('qpg-jev-none-');
    const e = env({ body: QUESTION });
    const moves = await routeAtEntrance(e, { ...gateOpts(dir), questionJev: fake({ 'not-a-policy-question': 0.91, 'closed-hand-wip-release': 0.05 }) });
    expect(moves.map((m) => m.kind)).toEqual(['policy-gap']);
    expect(e.to).toBe('OP');
    expect(e.refs).toEqual(['policy-gap:unmatched']);
    const gaps = readFileSync(join(dir, 'question-policy-gaps.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(gaps.map((g) => [g.event, g.jev, g.word])).toEqual([['policy-gap', 'none', 'not-a-policy-question']]);
  });

  test('Jev below threshold (rule p 0.55 < 0.7) → delivered to OP', async () => {
    const e = env({ body: QUESTION });
    const moves = await routeAtEntrance(e, { ...gateOpts(null), questionJev: fake({ 'closed-hand-wip-release': 0.55, 'not-a-policy-question': 0.45 }) });
    expect(moves.map((m) => m.kind)).toEqual(['policy-gap']);
    expect(e.to).toBe('OP');
  });

  test('Jev timeout → delivered to OP (fail-open to delivery) + the gap event records jev unavailable · timeout', async () => {
    const dir = tmp('qpg-jev-timeout-');
    const e = env({ body: QUESTION });
    const never = { table: shortTable, transport: (_req: JevRequest, signal: AbortSignal) => new Promise<JevResponse>((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')))) };
    const moves = await routeAtEntrance(e, { ...gateOpts(dir), questionJev: never });
    expect(moves.map((m) => m.kind)).toEqual(['policy-gap']);
    expect(moves[0]!.note.includes('Jev 판정 불가(timeout)')).toBe(true);
    expect(e.to).toBe('OP');
    const gaps = readFileSync(join(dir, 'question-policy-gaps.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(gaps.map((g) => [g.jev, g.reason])).toEqual([['unavailable', 'timeout']]);
  });

  test('no injected Jev under bun test → no live call, delivered as a gap', async () => {
    const e = env({ body: QUESTION });
    const moves = await routeAtEntrance(e, gateOpts(null));
    expect(moves.map((m) => m.kind)).toEqual(['policy-gap']);
    expect(moves[0]!.note.includes('Jev 판정 불가(no-live-in-test)')).toBe(true);
    expect(e.to).toBe('OP');
  });

  test('the bypass list never reaches Jev: decision p0 from CLAUDE-OP · crown directive · human origin', async () => {
    asked.length = 0;
    const overs: Partial<EntranceEnvelope>[] = [{ from: 'CLAUDE-OP', kind: 'decision', priority: 1 }, { crownDirective: '1203-15' }, { origin: { kind: 'human' } }];
    for (const over of overs) {
      const e = env({ body: INCIDENT_BODY, ...over });
      const moves = await routeAtEntrance(e, { ...gateOpts(null), questionJev: fake({ 'coordinator-cell-pool-release': 0.99 }) });
      expect(moves.filter((m) => m.kind.startsWith('policy-'))).toEqual([]);
      expect(e.to).toBe('OP');
    }
    expect(asked.length).toBe(0);
  });

  test('Jev cannot enforce an auto rule for a hand raise, even if the transport returns that rule', async () => {
    asked.length = 0;
    const e = env({ kind: 'hand-raise' });
    const moves = await routeAtEntrance(e, { ...gateOpts(null), questionJev: fake({ 'coordinator-cell-pool-release': 0.99 }) });
    expect(asked).toHaveLength(1);
    expect(asked[0]!.criteria).not.toContain('coordinator-cell-pool-release');
    expect(moves.map((m) => m.kind)).toEqual(['policy-gap']);
    expect(e.to).toBe('OP');
  });

  test('a structured ref hit never asks Jev', async () => {
    asked.length = 0;
    const e = env({ refs: ['cause:missing-subcell'] });
    const moves = await routeAtEntrance(e, { ...gateOpts(null), questionJev: fake({ 'not-a-policy-question': 1 }) });
    expect(moves.map((m) => [m.kind, m.rule])).toEqual([['policy-batch', 'subcell-open-delegated']]);
    expect(asked.length).toBe(0);
  });
});

test('QA-UP-MAIL-QUESTION-HAND-HAND-5D85EA: known peer questions get a door owned by the asker', async () => {
  const post = env({ to: 'HAND-21', refs: ['cause:coordinator-owned-pool-empty'] });
  const moves = await routeAtEntrance(post, gateOpts(null));
  expect(moves).toEqual([expect.objectContaining({
    kind: 'policy-batch', to: 'HAND-21', into: 'COS', owner: 'HAND-20',
    rule: 'peer-cell-owner-lookup', door: 'eln work who <cell>',
  })]);
  expect(post.body).toContain('Look up the current cell owner');
  for (const control of [
    { refs: ['cell:UNKNOWN'] },
    { replyTo: 42 },
    { priority: 1 },
    { from: 'TC' },
    { to: 'TC' },
  ]) {
    const peer = env({ to: 'HAND-21', refs: ['cause:coordinator-owned-pool-empty'], ...control });
    const addressed = peer.to;
    expect(await routeAtEntrance(peer, gateOpts(null))).toEqual([]);
    expect(peer.to).toBe(addressed);
  }
});

test('QA-UP-MAIL-QUESTION-HAND-T1-TC-581016: tagged HAND-T1 questions get the delegated door', async () => {
  const dir = tmp('qpg-hand-t1-');
  const post = env({ from: 'HAND-T1', to: 'TC', refs: ['cause:missing-prereq-cell'] });
  const moves = await routeAtEntrance(post, gateOpts(dir));
  expect(moves).toEqual([expect.objectContaining({
    kind: 'policy-batch', to: 'TC', into: 'COS', owner: 'HAND-T1',
    rule: 'hand-coordinator-open-prerequisite', door: DOOR_SUBCELL,
  })]);
  expect(receipts(dir)).toEqual([expect.objectContaining({ addressed: 'TC', executor: 'HAND-T1' })]);
});

test('HAND-T1→TC QA ledger and untouched delivery in the same window across three seeds', async () => {
  const root = tmp('qa-hand-t1-sim-');
  for (const seed of [1, 2, 3]) {
    const events: unknown[] = [];
    const result = await handT1Scenarios[0]!.run({
      engine: 'legacy', seed, universeRoot: root,
      recorder: { event: (_: string, data: unknown) => events.push(data) },
    } as unknown as Parameters<(typeof handT1Scenarios)[number]['run']>[0]);
    expect(result).toEqual({ ok: true });
    expect(events).toEqual([{ counts: [{ total: 9, noAnswer: 6 }, { total: 5, noAnswer: 2 }] }]);
  }
}, 180_000);
