import { readLedger } from './land-graph.js';
import { parse as parseYaml } from 'yaml';
import { landTickWaiverLine, readReviewWaiverAttempt, readReviewWaiverTick, REVIEW_WAIVER_TICK_FILE, reviewWaiverDecisionAgeMin, runReviewWaiverTick, watchReviewWaiver } from './review-waiver-tick.js';
// LAND-REVIEW-WAIVER-DELEGATION (0.4.6 P0 · 12-05 15:31 · 15:52) — literal scenes of every path in a test universe: temp state roots ·
// a real decision ledger · a fake PR ledger state · fake Telegram callbacks through the real card service. No real Telegram.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DecisionLedger } from '../decisions/decision-ledger.js';
import { filterDecisionKind } from '../cli/decision-list-format.js';
import {
  appendCardStatus, CARD_V2_REF, CROWN_SIGN_PRIVATE_REF, DecisionCardService, parseTap, type CardRef, type CardTransport, type CardView, type DecisionCardUi,
} from '../decisions/decision-cards.js';
import type { PrInfo } from './land-graph.js';
import { loadReviewHoldPolicy, parseReviewHoldPolicy, readReviewWaivers, reviewAdmission, writeReviewWaiver, type ReviewAdmission, type ReviewHoldFacts } from './review-hold.js';
import {
  classifyFindings, draftAiReason, judgeWaiver, pickRationale, resolveWaiverReason, loadReviewWaiverPolicy, parseReviewWaiverPolicy, readAudit, reviewWaiverLine, reviewWaiverRef, runReviewWaiver, tryLoadReviewWaiverPolicy,
  type PregateFact, type PrState, type RationaleFact, type ReviewFact, type ReviewWaiverPorts, type WaiverFacts,
} from './review-waiver.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = (p: string) => { const d = mkdtempSync(join(tmpdir(), p)); dirs.push(d); return d; };

// Literal policies (independent of the shipped YAML; one scene proves the shipped files parse).
const POLICY_TEXT = `
version: 1
delegations:
  - id: crown-test-over-strict
    granted_by: CROWN
    granted_at: '2026-12-05T11:43:00+09:00'
    directive: 'crown-directive test'
    approval: 'crown-directive test approval'
    expires_at: '2027-01-05T00:00:00+09:00'
    scope: { functional_must_fix: true, security4_path_contact: true }
require:
  pregate_status: [GREEN, LIGHT_PASS_NOT_FULL_GATE]
  pregate_carried_ok: true
  rationale_markers: ['[review-over-strict]', '과한 지적']
  rationale_after_review: true
  rationale_grace_min: 30
  rationale_min_chars: 12
  rationale_authors: [claude-op, joosung80]
  auto_rationale: { enabled: false, after_min: 30, marker: '[review-waiver:auto-rationale]' }
ai: { brain: brain-base, timeout_ms: 2000, reason_chars: 240 }
classes: { over-strict: Overly strict, out-of-scope: Out of scope, test-already-exists: Test already exists, design-preference: Design preference }
unclassified_label: Unclassified
crown_escalation_classes: [security]
card:
  raised_by: TRAIN-MANAGER
  tier: first_class
  void_on_head_change: true
  void_reason: 'head 바뀜 · 무효'
  crown_via: [telegram]
  yes_reasons: ['과한 지적', '범위 밖 · FU 칸으로', '이미 시험 있음', '설계 선호 차이']
  no_reasons: ['실결함 맞음 · 고쳐라', '보안 우려']
  max_findings: 5
  finding_lines: 3
  line_chars: 48
  rationale_chars: 300
  batch_group: review-waiver
  kind: review-waiver
audit: { ledger: land-graph/review-waiver-audit.jsonl, state: land-graph/review-waiver-state.json }
digest: { hour_kst: 9, kind: op-report, send_when_empty: false }
run: { slow_after_sec: 120, lock_stale_min: 90, tick_every_min: 5, stale_alarm_min: 30, land_tick_fallback: true, budget_sec: 120, admission_cache_min: 30 }
`;
const POLICY = parseReviewWaiverPolicy(POLICY_TEXT);
const HOLD = parseReviewHoldPolicy(`
version: 1
require_review: { pregate_status: [REVIEW_REQUIRED], min_candidates: 1, security4_path_contact: true }
clear_verdicts: [pass, warn]
fail_verdicts: [fail]
fail_blocks_head: true
waiver:
  ledger: land-graph/review-waivers.jsonl
  actors: [CROWN, OP]
  delegated_actor_prefix: 'DELEGATION:'
  delegation_policy: graphs/policies/review-waiver-delegation.yaml
  head_exact_via: [telegram]
held: { labels: ['hold:review'], title_markers: ['[hold:review]'] }
`, { delegationsText: POLICY_TEXT });
const UI: DecisionCardUi = { snoozeMin: 60, reminderEveryMin: 120, reminderMax: 2, batchMin: 2, nonceHex: 8 };

const H1 = '1111111111111111111111111111111111111111';
const H2 = '2222222222222222222222222222222222222222';
const OWNER = '777000';
const NOW = new Date('2026-12-05T07:00:00Z'); // 16:00 KST
const FAIL_AT = '2026-12-05T06:00:00Z';
const pr = (n: number, head = H1): PrInfo => ({ number: n, head, base: 'main', draft: false, state: 'OPEN', title: `fix: scene ${n}`, author: 'TC', files: ['src/kit/sample/x.ts'] });
const REVIEW: ReviewFact = { securityFindings: [], mustFix: ['Missing edge-case test for an empty list'], reviewer: 'gpt-6.1-terra', failAt: FAIL_AT };
const GREEN: PregateFact = { status: 'LIGHT_PASS_NOT_FULL_GATE', head: H1, carried: false };
const AI_TEXT = '리뷰 지적은 빈 목록 경계 시험 하나로 런타임 경로를 바꾸지 않습니다. 기존 시험이 같은 경로를 덮습니다.';
const fakeLlm = (text = AI_TEXT) => { const calls: string[] = []; const fn = async (prompt: string) => { calls.push(prompt); return JSON.stringify({ reason: text, classes: 'over-strict', outcome: 'ok' }); }; return Object.assign(fn, { calls }); };
const RATIONALE: RationaleFact = { at: '2026-12-05T06:10:00Z', author: 'claude-op', url: 'https://example.test/pr/42901#c1', text: '[review-over-strict]\n1. [over-strict] edge-case test only — no runtime path changes' };

class FakeTransport implements CardTransport {
  readonly platform = 'telegram' as const;
  sent: Array<{ chat: string; view: CardView }> = [];
  edits: Array<{ ref: CardRef; view: CardView }> = [];
  notes: string[] = [];
  editFail = false;
  async ownerChats() { return [OWNER]; }
  async send(chat: string, view: CardView): Promise<CardRef | null> { this.sent.push({ chat, view }); return { chat, message: String(9000 + this.sent.length) }; }
  async edit(ref: CardRef, view: CardView) { if (this.editFail) throw new Error('edit failed'); this.edits.push({ ref, view }); }
  async notify(_c: string, text: string) { this.notes.push(text); }
}

interface World {
  ports: ReviewWaiverPorts; ledger: DecisionLedger; stateRoot: string; prs: PrInfo[];
  sentBack: Array<{ pr: number; head: string; reason: string; findings: readonly string[] }>; comments: Array<{ pr: number; body: string }>;
  digests: string[]; commentsRead: number[]; service: DecisionCardService; transport: FakeTransport; set(now: Date): void;
  prStates: Map<number, PrState>; commentOk: boolean; digestOk: boolean;
}
function world(o: { prs?: PrInfo[]; review?: (n: number) => ReviewFact | null; pregate?: (p: PrInfo) => PregateFact | null; comments?: (n: number) => RationaleFact[];
  callLLM?: ((p: string) => Promise<string>) | null; carried?: boolean } = {}): World {
  const stateRoot = tmp('rw-land-');
  let now = NOW;
  let nonce = 0;
  const ledger = new DecisionLedger({ stateDir: tmp('rw-dec-'), now: () => now, resolveVersion: () => ({ released: '0.4.5', dev: '0.4.6-dev.0' }) as never });
  const transport = new FakeTransport();
  const service = new DecisionCardService({ transport, ownerIds: [OWNER], ledger, now: () => now, signer: null, ui: UI,
    nonce: () => (++nonce).toString(16).padStart(8, '0'), pendingQuestions: () => ({ ok: true, questions: [] }) as never });
  const w: World = {
    ledger, stateRoot, prs: o.prs ?? [pr(42901)], sentBack: [], comments: [], digests: [], commentsRead: [], service, transport,
    set: (d) => { now = d; }, prStates: new Map(), commentOk: true, digestOk: true, ports: undefined as never,
  };
  w.ports = {
    now: () => now, stateRoot,
    listPrs: async () => w.prs,
    // The real admission over the fake PR ledger state: one FAIL on H1 · waivers from the real waiver ledger.
    admission: (p): ReviewAdmission => reviewAdmission({
      pr: p.number, head: p.head, title: p.title, labels: [], files: p.files, landHold: null, pregateSecurity: { status: 'REVIEW_REQUIRED', candidates: 2 },
      reviews: [{ head: H1, verdict: 'FAIL', reviewer: 'gpt-6.1-terra', at: FAIL_AT }], waivers: readReviewWaivers(stateRoot, HOLD, p.number),
      carries: () => (o.carried ? { same: true, via: 'patch-id', patchId: 'p'.repeat(40) } : { same: false, unmeasured: false, reason: 'PR-own diff changed' }),
    }, HOLD),
    pregate: o.pregate ?? (() => GREEN),
    review: (n) => (o.review ? o.review(n) : REVIEW),
    securityPathContact: () => false,
    comments: async (n) => { w.commentsRead.push(n); return o.comments ? o.comments(n) : [RATIONALE]; },
    comment: async (n, body) => { if (!w.commentOk) return false; w.comments.push({ pr: n, body }); return true; },
    prState: async (n) => w.prStates.get(n) ?? null,
    prNow: async (n) => w.prs.find(p => p.number === n) ?? null,
    prUrl: (n) => `https://example.test/pull/${n}`,
    diffStats: () => '2 files changed, 10 insertions(+), 1 deletion(-)',
    ledger,
    cardMessage: (id) => { try { const s = JSON.parse(readFileSync(join(ledger.path, '..', 'cards-telegram.json'), 'utf8')) as { cards: Record<string, { refs: CardRef[] }> }; return s.cards[id]?.refs[0]?.message ?? null; } catch { return null; } },
    cardStatus: (id, line) => appendCardStatus(dirname(dirname(ledger.path)), id, line, now),
    crownIds: () => [OWNER],
    sendBack: async (p, head, reason, findings, _id, so) => { if (w.commentOk && so.comment) w.sentBack.push({ pr: p.number, head, reason, findings }); return { mailed: so.mail, commented: !so.comment || w.commentOk }; },
    digest: async (text) => { if (!w.digestOk) return false; w.digests.push(text); return true; },
    reviewHoldPolicy: () => HOLD,
    callLLM: o.callLLM === undefined ? fakeLlm() : o.callLLM,
  };
  return w;
}
const run = (w: World, policy = POLICY) => runReviewWaiver(w.ports, policy, { root: join(w.stateRoot, 'graph-state') });
const admitted = (w: World, p: PrInfo) => w.ports.admission(p);
const nonceOf = (w: World, id: string): string => (JSON.parse(readFileSync(join(w.ledger.path, '..', 'cards-telegram.json'), 'utf8')) as { cards: Record<string, { nonce: string }> }).cards[id]!.nonce;
const tapAs = (w: World, id: string, tail: string, chat = OWNER, user = OWNER) => w.service.tap(user, `dec:${id}:${tail}:n${nonceOf(w, id)}`, { chatId: chat });
const SEC = () => ({ ...REVIEW, securityFindings: ['auth:bypass'] });
/** One open card for PR 42901 (security finding → card), sent by the card service. */
async function cardWorld(o: Parameters<typeof world>[0] = { review: SEC }) {
  const w = world(o);
  await run(w);
  await w.service.tick();
  const [card] = w.ledger.list({ status: 'open' });
  return { w, id: card!.id };
}

describe('LAND-REVIEW-WAIVER-DELEGATION · delegation paths', () => {
  test('auto-waive happy path: GREEN ⊕ non-security ⊕ rationale ⊕ same diff → DELEGATION waiver with a composed reason ⊕ audit ⊕ PR comment', async () => {
    const w = world();
    expect(admitted(w, w.prs[0]!)).toMatchObject({ admit: false, cls: 'review-fail' });
    const r = await run(w);
    expect(r.status).toBe('done');
    expect(r.path).toEqual(['collect', 'settle', 'judge', 'route', 'waive', 'escalate', 'digest', 'owner-plan', 'owner-route', 'done']);
    expect(r.waived).toHaveLength(1);
    const reason = r.waived[0]!.reason;
    expect(reason).toContain('Automatic waiver under delegation crown-test-over-strict');
    expect(reason).toContain(RATIONALE.url!);
    expect(reason).toContain('1) [Overly strict] Missing edge-case test for an empty list');
    expect(reason.startsWith(`🤖 AI-proposed reason: ${AI_TEXT}`)).toBe(true);
    expect(readReviewWaivers(w.stateRoot, HOLD, 42901)[0]).toMatchObject({ reasonSource: 'ai', aiDraft: AI_TEXT });
    expect(readReviewWaivers(w.stateRoot, HOLD, 42901)).toMatchObject([{ head: H1, by: 'DELEGATION:CROWN-TEST-OVER-STRICT', via: 'policy', ref: 'crown-test-over-strict' }]);
    expect(readAudit(w.stateRoot, POLICY)).toMatchObject([{ pr: 42901, head: H1, actor: 'delegation:crown-test-over-strict', outcome: 'auto-waived', reason, reasonSource: 'ai', aiDraft: AI_TEXT, rationale: RATIONALE.url }]);
    expect(w.comments[0]!.body).toContain('Review waived under standing delegation');
    expect(w.comments[0]!.body).toContain('🤖 AI-proposed reason');
    expect(admitted(w, w.prs[0]!)).toMatchObject({ admit: true, via: 'waiver' });
    expect(w.ledger.list({ status: 'all' })).toHaveLength(0);
  });

  test('security-4 finding → one v2 card (private signing · recommends NO · not batch-eligible) · rationale linked · no second card', async () => {
    const w = world({ review: SEC });
    const r = await run(w);
    expect(r.waived).toEqual([]);
    expect(r.escalated).toMatchObject([{ batchYes: false }]);
    const [card] = w.ledger.list({ status: 'open' });
    expect(card!.refs).toEqual([reviewWaiverRef(42901, H1), 'class:security', 'pr:42901', 'kind:review-waiver', 'tier:first_class', CROWN_SIGN_PRIVATE_REF, CARD_V2_REF, 'batch:review-waiver', `review-fail-at:${FAIL_AT}`]);
    expect(card!.recommendation).toMatchObject({ option: 'b' });
    expect(card!.options[0]!.reasons).toEqual(POLICY.card.yesReasons as string[]);
    expect(card!.pendingQuestion).toContain('[Security] auth:bypass');
    expect(card!.pendingQuestion).toContain('🔗 diff https://example.test/pull/42901/files');
    expect(w.commentsRead).toEqual([42901]); // the card carries OP's rationale even when a security finding blocks the auto path
    expect((await run(w)).escalated).toEqual([]);
    expect(w.ledger.list({ status: 'all' })).toHaveLength(1);
  });

  test('expired delegation → repair, never an auto-waiver', async () => {
    const w = world();
    w.set(new Date('2027-01-06T00:00:00Z'));
    const r = await run(w);
    expect(r.waived).toEqual([]);
    expect(r.repair[0]!.reasons).toContain('No active standing delegation');
  });

  test('missing rationale waits inside the grace, then repair · a later rationale auto-waives', async () => {
    let comments: RationaleFact[] = [];
    const w = world({ comments: () => comments });
    w.set(new Date(Date.parse(FAIL_AT) + 10 * 60_000));
    expect((await run(w)).waiting).toHaveLength(1);
    w.set(new Date(Date.parse(FAIL_AT) + 40 * 60_000));
    expect((await run(w)).repair[0]!.reasons).toContain('The pull request has no rationale comment');
    comments = [{ at: new Date(Date.parse(FAIL_AT) + 41 * 60_000).toISOString(), author: 'claude-op', text: '과한 지적 — style only, no runtime path touched' }];
    w.set(new Date(Date.parse(FAIL_AT) + 45 * 60_000));
    expect((await run(w)).waived).toHaveLength(1);
    expect(w.ledger.list({ status: 'all' })).toEqual([]);
  });

  test('judge: pregate not GREEN · changed diff · unreadable review → repair · OP classes come from the rationale tags in order', () => {
    const f: WaiverFacts = { pr: 1, head: H1, failHead: H1, reviewed: 'same-head', pregate: { ...GREEN, status: 'RED' }, review: REVIEW, securityPathContact: false, rationale: RATIONALE };
    expect(judgeWaiver(f, POLICY, NOW)).toMatchObject({ kind: 'repair', reasons: ['Pre-landing checks did not pass (RED)'] });
    expect(judgeWaiver({ ...f, pregate: GREEN, reviewed: 'changed' }, POLICY, NOW)).toMatchObject({ kind: 'repair' });
    expect(judgeWaiver({ ...f, pregate: GREEN, review: null }, POLICY, NOW)).toMatchObject({ kind: 'repair' });
    // Another head's GREEN receipt without verified diff identity never auto-waives.
    expect(judgeWaiver({ ...f, pregate: { ...GREEN, head: H2, carried: false } }, POLICY, NOW)).toMatchObject({ kind: 'repair', reasons: ['The verification receipt belongs to a different commit with unverified changes'] });
    expect(classifyFindings(['a', 'b', 'c'], { ...RATIONALE, text: '[review-over-strict]\n- [test-already-exists] a\n- [design-preference] b' }, POLICY)).toEqual(['test-already-exists', 'design-preference', null]);
  });

  test('a delegated waiver must name a signed delegation inside its window; a Telegram CROWN waiver never carries to another head', () => {
    const root = tmp('rw-hold-');
    expect(() => writeReviewWaiver(root, HOLD, { pr: 1, head: H1, by: 'DELEGATION:made-up', reason: 'x' }, NOW)).toThrow('not a waiver actor');
    expect(() => writeReviewWaiver(root, HOLD, { pr: 1, head: H1, by: 'DELEGATION:crown-test-over-strict', reason: 'x' }, new Date('2027-02-01T00:00:00Z'))).toThrow('not a waiver actor');
    const base: Omit<ReviewHoldFacts, 'waivers'> = { pr: 1, head: H2, title: 't', labels: [], files: ['src/x.ts'], landHold: null, pregateSecurity: { status: 'REVIEW_REQUIRED', candidates: 2 },
      reviews: [{ head: H1, verdict: 'FAIL', reviewer: 'r', at: FAIL_AT }], carries: () => ({ same: true, via: 'patch-id', patchId: 'p'.repeat(40) }) };
    const forged = { pr: 1, head: H1, by: 'DELEGATION:MADE-UP', reason: 'x', at: NOW.toISOString() };
    expect(reviewAdmission({ ...base, head: H1, waivers: [forged] }, HOLD)).toMatchObject({ admit: false, cls: 'review-fail' });
    const tg = { pr: 1, head: H1, by: 'CROWN', reason: 'x', at: NOW.toISOString(), via: 'telegram' };
    expect(reviewAdmission({ ...base, waivers: [tg] }, HOLD)).toMatchObject({ admit: false, cls: 'review-fail' });
    expect(reviewAdmission({ ...base, head: H1, waivers: [tg] }, HOLD)).toMatchObject({ admit: true, via: 'waiver' });
    expect(reviewAdmission({ ...base, waivers: [{ ...tg, via: 'tty' }] }, HOLD)).toMatchObject({ admit: true, via: 'waiver' });
  });

  test('a marker without a reason is no rationale (repair after the grace) · the delegation file change is seen by the cached hold policy', async () => {
    const w = world({ comments: () => [{ ...RATIONALE, text: '[review-over-strict]' }] });
    const r = await run(w);
    expect(r.waived).toEqual([]);
    expect(r.repair[0]!.reasons).toContain('The pull request has no rationale comment');
    expect(loadReviewHoldPolicy()).toBe(loadReviewHoldPolicy());
  });

  test('a FAIL reviewed after a delegated waiver blocks again (a new security finding is never covered) · a reopened PR on the same head stays withdrawn', async () => {
    const w = world();
    await run(w);
    const p = w.prs[0]!;
    expect(admitted(w, p)).toMatchObject({ admit: true, via: 'waiver' });
    const later = { pr: p.number, head: p.head, title: p.title, labels: [], files: p.files, landHold: null, pregateSecurity: { status: 'REVIEW_REQUIRED', candidates: 2 },
      reviews: [{ head: H1, verdict: 'FAIL', reviewer: 'r', at: FAIL_AT }, { head: H1, verdict: 'FAIL', reviewer: 'r', at: new Date(NOW.getTime() + 60_000).toISOString() }],
      waivers: readReviewWaivers(w.stateRoot, HOLD, p.number), carries: () => ({ same: false, unmeasured: false, reason: 'x' }) } as ReviewHoldFacts;
    expect(reviewAdmission(later, HOLD)).toMatchObject({ admit: false, cls: 'review-fail' });
    const { w: c, id } = await cardWorld();
    c.prs = [];
    // Closed = the PR reads as not OPEN (a PR only missing from the list is read again · REVIEW-WAIVER-SETTLE-HELD-NOT-CLOSED).
    const readNow = c.ports.prNow;
    c.ports.prNow = async (n) => ({ ...pr(n), state: 'CLOSED' as const });
    await run(c);
    expect(c.ledger.show(id).status).toBe('withdrawn');
    c.ports.prNow = readNow;
    c.prs = [pr(42901)];
    const r = await run(c);
    expect(r.escalated).toEqual([]);
    expect(c.ledger.list({ status: 'all' })).toHaveLength(1);
  });

  test('a delegated waiver written at the same millisecond as a FAIL does not cover it (ties void)', () => {
    const at = NOW.toISOString();
    const facts = { pr: 1, head: H1, title: 't', labels: [], files: ['src/x.ts'], landHold: null, pregateSecurity: { status: 'REVIEW_REQUIRED', candidates: 2 },
      reviews: [{ head: H1, verdict: 'FAIL', reviewer: 'r', at }], carries: () => ({ same: false, unmeasured: false, reason: 'x' }),
      waivers: [{ pr: 1, head: H1, by: 'DELEGATION:CROWN-TEST-OVER-STRICT', reason: 'x', at }] } as ReviewHoldFacts;
    expect(reviewAdmission(facts, HOLD)).toMatchObject({ admit: false, cls: 'review-fail' });
    expect(reviewAdmission({ ...facts, waivers: [{ ...facts.waivers[0]!, at: new Date(NOW.getTime() + 1).toISOString() }] }, HOLD)).toMatchObject({ admit: true, via: 'waiver' });
  });

  test('a new FAIL that lands while the AI drafts the reason stops the auto-waiver (re-verified before writing)', async () => {
    let failAt = FAIL_AT;
    const slowLlm = async () => { failAt = new Date(NOW.getTime() + 60_000).toISOString(); return JSON.stringify({ reason: AI_TEXT, classes: 'over-strict', outcome: 'ok' }); };
    const w = world({ review: () => ({ ...REVIEW, failAt }), callLLM: slowLlm });
    const r = await run(w);
    expect(r.waived).toEqual([]);
    expect(readReviewWaivers(w.stateRoot, HOLD, 42901)).toEqual([]);
    expect(readAudit(w.stateRoot, POLICY).map(a => a.outcome)).toContain('auto-waive-skipped');
  });

  test('a review that turns unreadable while the AI drafts stops the auto-waiver (unknown is never the same FAIL)', async () => {
    let readable = true;
    const slowLlm = async () => { readable = false; return JSON.stringify({ reason: AI_TEXT, classes: 'over-strict', outcome: 'ok' }); };
    const w = world({ review: () => (readable ? REVIEW : null), callLLM: slowLlm });
    const r = await run(w);
    expect(r.waived).toEqual([]);
    expect(readReviewWaivers(w.stateRoot, HOLD, 42901)).toEqual([]);
  });

  test('a head that moves while the AI drafts the reason stops the auto-waiver (the PR is read again before writing)', async () => {
    let w!: World;
    const slowLlm = async () => { w.prs = [pr(42901, H2)]; return JSON.stringify({ reason: AI_TEXT, classes: 'over-strict', outcome: 'ok' }); };
    w = world({ callLLM: slowLlm });
    const r = await run(w);
    expect(r.waived).toEqual([]);
    expect(readReviewWaivers(w.stateRoot, HOLD, 42901)).toEqual([]);
    expect(readAudit(w.stateRoot, POLICY).find(a => a.outcome === 'auto-waive-skipped')?.why).toContain('head OPEN');
  });

  test('an unreadable review goes to repair without sending a card', async () => {
    const w = world({ review: () => null });
    expect((await run(w)).repair).toHaveLength(1);
    await w.service.tick();
    expect(w.transport.sent).toEqual([]);
    expect(w.ledger.list({ status: 'all' })).toEqual([]);
  });

  test('a tap whose card edits all fail still consumes the nonce (replay refused) · the card is re-rendered on the next tick', async () => {
    const { w, id } = await cardWorld();
    const data = `dec:${id}:info:n${nonceOf(w, id)}`;
    w.transport.editFail = true;
    expect((await w.service.tap(OWNER, data, { chatId: OWNER })).kind).toBe('info');
    expect((await w.service.tap(OWNER, data, { chatId: OWNER })).kind).toBe('refused');
    w.transport.editFail = false;
    const before = w.transport.edits.length;
    await w.service.tick();
    expect(w.transport.edits.length).toBeGreaterThan(before);
  });

  test('concurrent taps with the same nonce: only one is accepted', async () => {
    const { w, id } = await cardWorld();
    const data = `dec:${id}:info:n${nonceOf(w, id)}`;
    const [x, y] = await Promise.all([w.service.tap(OWNER, data, { chatId: OWNER }), w.service.tap(OWNER, data, { chatId: OWNER })]);
    expect([x.kind, y.kind].sort()).toEqual(['info', 'refused']);
  });

  test('a marker comment from an unauthorized login never enables an auto-waiver', async () => {
    const w = world({ comments: () => [{ ...RATIONALE, author: 'drive-by-user' }] });
    const r = await run(w);
    expect(r.waived).toEqual([]);
    expect(r.repair[0]!.reasons).toContain('The pull request has no rationale comment');
  });

  test('AI reason: the LLM node drafts it (fake LLM) · a failing or late LLM falls back to the template · break-glass reason sources', async () => {
    const llm = fakeLlm();
    const input = { pr: 1, title: 't', securityFindings: [], mustFix: ['a', 'b'], rationale: 'style only', diffStats: '1 file' };
    const root = tmp('rw-ai-');
    const ai = await draftAiReason(input, POLICY, llm, { root });
    expect(ai).toMatchObject({ reason: AI_TEXT, source: 'ai', classes: ['over-strict', null] });
    expect(llm.calls[0]).toContain('"findings":["a","b"]');
    expect(await draftAiReason(input, POLICY, async () => { throw new Error('provider down'); }, { root })).toMatchObject({ source: 'template' });
    const slow = parseReviewWaiverPolicy(POLICY_TEXT.replace('timeout_ms: 2000', 'timeout_ms: 1000'));
    const t0 = Date.now();
    const late = await draftAiReason(input, slow, () => new Promise<string>(() => undefined), { root });
    expect(late).toMatchObject({ source: 'template' });
    expect(late.error).toContain('timeout');
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(late.reason).toContain('Open non-security findings: 2.');
    expect(await resolveWaiverReason(undefined, async () => ai)).toEqual({ reason: AI_TEXT, reasonSource: 'ai', aiDraft: AI_TEXT });
    expect(await resolveWaiverReason('  my own reason ', async () => ai)).toEqual({ reason: 'my own reason', reasonSource: 'custom' });
    expect((await resolveWaiverReason(undefined, async () => late)).reasonSource).toBe('template');
    // No LLM at all: the card and the auto path still work on the template.
    const w = world({ callLLM: null });
    const r = await run(w);
    expect(r.waived[0]!.reason).toContain('Summary');
    expect(readReviewWaivers(w.stateRoot, HOLD, 42901)[0]).toMatchObject({ reasonSource: 'template' });
  });

  test('daily digest: once per KST day after the hour, with the previous day\'s auto-waivers', async () => {
    const w = world();
    await run(w);
    expect(w.digests).toEqual([]);
    w.prs = [];
    w.set(new Date('2026-12-05T23:30:00Z'));
    await run(w);
    expect(w.digests).toEqual([]);
    w.set(new Date('2026-12-06T00:30:00Z'));
    expect((await run(w)).digest).toEqual({ sent: true, count: 1 });
    expect(w.digests[0]).toContain('#42901');
    await run(w);
    expect(w.digests).toHaveLength(1);
  });

  test('daily digest catch-up: a send failure across KST midnight keeps the missed day for the next digest', async () => {
    const w = world();
    await run(w); // 12-05 16:00 KST: auto-waived · the 12-04 digest (empty) is stamped
    w.prs = []; w.digestOk = false;
    w.set(new Date('2026-12-06T00:30:00Z'));
    expect((await run(w)).digest).toBeNull();
    w.digestOk = true;
    w.set(new Date('2026-12-07T00:30:00Z'));
    expect((await run(w)).digest).toEqual({ sent: true, count: 1 });
    expect(w.digests[0]).toContain('2026-12-05~2026-12-06');
    expect(w.digests[0]).toContain('#42901');
  });

  test('a YES whose PR head moved after collect is void at signing (the PR is read again before writing)', async () => {
    const { w, id } = await cardWorld();
    await tapAs(w, id, 'a:rd');
    const listed = w.prs;
    w.ports.prNow = async () => pr(42901, H2); // moved after listPrs ran
    w.ports.listPrs = async () => listed;
    const r = await run(w);
    expect(r.signed).toEqual([]);
    expect(r.voided).toMatchObject([{ decision: id }]);
    expect(readReviewWaivers(w.stateRoot, HOLD, 42901)).toEqual([]);
  });

  test('REVIEW-WAIVER-SETTLE-HELD-NOT-CLOSED: a YES whose OPEN PR is missing from the run list waits (unreadable) and then signs — never void', async () => {
    const { w, id } = await cardWorld();
    await tapAs(w, id, 'a:rd');
    const open = w.prs;
    // The run's list lost the PR (priority refresh held it: head unreadable) and the PR itself cannot be read this run.
    w.ports.listPrs = async () => [];
    w.ports.prNow = async () => null;
    const r1 = await run(w);
    expect(r1.voided).toEqual([]);
    expect(r1.signed).toEqual([]);
    expect(r1.waiting).toEqual(expect.arrayContaining([expect.objectContaining({ pr: 42901, why: expect.stringContaining('unreadable at settle') })]));
    // Next run: still missing from the list, but the PR reads OPEN on the card's head → crown YES → CROWN waiver row → hold released.
    w.ports.prNow = async (n) => open.find(p => p.number === n) ?? null;
    const r2 = await run(w);
    expect(r2.voided).toEqual([]);
    expect(r2.signed).toMatchObject([{ pr: 42901, head: H1, decision: id }]);
    expect(readReviewWaivers(w.stateRoot, HOLD, 42901)).toMatchObject([{ head: H1, by: 'CROWN', via: 'telegram' }]);
    expect(admitted(w, open[0]!)).toMatchObject({ admit: true, via: 'waiver' });
  });

  test('REVIEW-WAIVER-SETTLE-HELD-NOT-CLOSED: an unanswered card whose OPEN PR is missing from the run list is kept · the later YES signs', async () => {
    const { w, id } = await cardWorld();
    const open = w.prs;
    w.ports.listPrs = async () => [];
    w.ports.prNow = async () => null; // unreadable this run
    const r1 = await run(w);
    expect(r1.voided).toEqual([]);
    expect(w.ledger.show(id).status).toBe('open');
    w.ports.prNow = async (n) => open.find(p => p.number === n) ?? null; // reads OPEN on the card's head
    const r2 = await run(w);
    expect(r2.voided).toEqual([]);
    expect(w.ledger.show(id).status).toBe('open');
    await tapAs(w, id, 'a:rd');
    const r3 = await run(w);
    expect(r3.signed).toMatchObject([{ pr: 42901, head: H1, decision: id }]);
    expect(admitted(w, open[0]!)).toMatchObject({ admit: true, via: 'waiver' });
  });

  test('REVIEW-WAIVER-SETTLE-HELD-NOT-CLOSED: a CLOSED PR with no head voids the YES (state before head)', async () => {
    const { w, id } = await cardWorld();
    await tapAs(w, id, 'a:rd');
    w.ports.listPrs = async () => [];
    w.ports.prNow = async () => ({ ...w.prs[0]!, state: 'CLOSED' as const, head: '' });
    const r = await run(w);
    expect(r.signed).toEqual([]);
    expect(r.voided).toMatchObject([{ decision: id }]);
  });

  test('REVIEW-WAIVER-SETTLE-HELD-NOT-CLOSED: a YES whose PR reads CLOSED is still void', async () => {
    const { w, id } = await cardWorld();
    await tapAs(w, id, 'a:rd');
    const closed = { ...w.prs[0]!, state: 'CLOSED' as const };
    w.ports.listPrs = async () => [];
    w.ports.prNow = async () => closed;
    const r = await run(w);
    expect(r.signed).toEqual([]);
    expect(r.voided).toMatchObject([{ decision: id }]);
    expect(readReviewWaivers(w.stateRoot, HOLD, 42901)).toEqual([]);
  });

  test('the shipped policies parse: the delegation is live and the land review hold names it', () => {
    const p = loadReviewWaiverPolicy();
    expect(p.delegations[0]!.id).toBe('crown-1205-1143-over-strict');
    const h = loadReviewHoldPolicy();
    expect(h.delegatedActorPrefix).toBe('DELEGATION:');
    expect(h.delegations.map(d => d.id)).toEqual(['crown-1205-1143-over-strict']);
    expect(h.headExactVia).toEqual(['telegram']);
  });
});

describe('LAND-REVIEW-WAIVER-DELEGATION · Telegram HITL', () => {
  test('reason chip flow: YES → chips → «과한 지적» → CROWN waiver with that reason · card edited «서명됨 · 열차 탑승», then «착지됨»', async () => {
    const { w, id } = await cardWorld();
    expect(w.transport.sent[0]!.view.text.split('\n').slice(1, 4).map(l => l.split(':')[0])).toEqual(['무엇', '왜 막힘', '권고']);
    const chips = await tapAs(w, id, 'a');
    expect(chips.kind).toBe('reasons');
    expect((chips as { view: CardView }).view.buttons.flat().map(b => b.label)).toEqual([...POLICY.card.yesReasons, '✍️ 기타 (답장으로 입력)', '취소']);
    expect((await tapAs(w, id, 'a:r0')).kind).toBe('decided');
    expect(w.ledger.show(id).note).toBe('과한 지적');
    const r = await run(w);
    expect(r.signed).toMatchObject([{ pr: 42901, head: H1, decision: id, message: '9001', reason: '과한 지적' }]);
    expect(readReviewWaivers(w.stateRoot, HOLD, 42901)).toMatchObject([{ head: H1, by: 'CROWN', via: 'telegram', ref: `${id}:msg:9001` }]);
    expect(readAudit(w.stateRoot, POLICY).find(a => a.outcome === 'crown-signed')).toMatchObject({ actor: 'CROWN', via: 'telegram', reason: '과한 지적', platformUserId: OWNER, reasonSource: 'custom', aiDraft: AI_TEXT });
    // The signature lets the train take it in: the head's admission is open now.
    expect(admitted(w, w.prs[0]!)).toMatchObject({ admit: true, via: 'waiver' });
    expect(w.comments.at(-1)!.body).toContain('사유: 과한 지적');
    await w.service.tick();
    expect(w.transport.edits.at(-1)!.view.text).toMatch(/✅ 서명됨 \d\d:\d\d · 사유: 과한 지적 · 열차 탑승/);
    w.prs = []; w.prStates.set(42901, 'MERGED');
    expect((await run(w)).landed).toEqual([{ pr: 42901, decision: id, state: 'MERGED' }]);
    await w.service.tick();
    expect(w.transport.edits.at(-1)!.view.text).toContain('🚆 착지됨');
  });

  test('one tap «✅ YES · 🤖 AI 사유로» signs with the AI reason (source ai) · the card is raised once and listed by kind', async () => {
    const { w, id } = await cardWorld();
    const card = w.transport.sent[0]!.view;
    expect(card.text).toContain(`🤖 AI-proposed reason: ${AI_TEXT}`);
    expect(card.buttons[0]!.map(b => b.label)).toEqual(['✅ YES · 🤖 AI 사유로']);
    await run(w); await w.service.tick();
    expect(w.ledger.list({ status: 'all' })).toHaveLength(1);
    expect(filterDecisionKind(w.ledger.list({ status: 'all' }), 'review-waiver').map(e => e.id)).toEqual([id]);
    expect((await tapAs(w, id, 'a:rd')).kind).toBe('decided');
    expect(w.ledger.show(id).note).toBe(AI_TEXT);
    const r = await run(w);
    expect(r.signed[0]!.reason).toBe(AI_TEXT);
    expect(readReviewWaivers(w.stateRoot, HOLD, 42901)[0]).toMatchObject({ by: 'CROWN', via: 'telegram', reasonSource: 'ai', aiDraft: AI_TEXT });
    expect(w.comments.at(-1)!.body).toContain('사유(🤖 AI 사유)');
  });

  test('head change on a carried FAIL: the old card is voided and one new card is raised for the new head', async () => {
    const w = world({ review: SEC, carried: true });
    await run(w); await w.service.tick();
    const [old] = w.ledger.list({ status: 'open' });
    w.prs = [pr(42901, H2)];
    const r = await run(w);
    expect(r.voided).toMatchObject([{ decision: old!.id }]);
    expect(r.escalated).toMatchObject([{ pr: 42901, head: H2 }]);
    expect(w.ledger.list({ status: 'open' }).map(e => e.refs?.[0])).toEqual([reviewWaiverRef(42901, H2)]);
    expect((await run(w)).escalated).toEqual([]);
  });

  test('LAND-GATE-WAIVER-NOT-REVIEW-WAIVER C2: the card records the FAIL keys it showed and the YES signs exactly those (answers)', async () => {
    const w = world({ review: SEC });
    w.ports = { ...w.ports, failKeys: () => ['rf2:aaa'] };
    await run(w); await w.service.tick();
    const [card] = w.ledger.list({ status: 'open' });
    expect(card!.refs).toContain('review-fail-keys:rf2:aaa');
    await tapAs(w, card!.id, 'a:rd');
    const r = await run(w);
    expect(r.signed).toHaveLength(1);
    expect(readReviewWaivers(w.stateRoot, HOLD, 42901)).toMatchObject([{ by: 'CROWN', via: 'telegram', answers: ['rf2:aaa'] }]);
  });

  test('LAND-GATE-WAIVER-NOT-REVIEW-WAIVER C2: a FAIL key on file at the YES that the card did not show (stored after it, whatever its time) voids the YES', async () => {
    let keys = ['rf2:aaa'];
    const w = world({ review: SEC });
    w.ports = { ...w.ports, failKeys: () => keys };
    await run(w); await w.service.tick();
    const [card] = w.ledger.list({ status: 'open' });
    await tapAs(w, card!.id, 'a:rd');
    keys = ['rf2:aaa', 'rf2:bbb'];
    const r = await run(w);
    expect(r.signed).toEqual([]);
    expect(r.voided).toMatchObject([{ decision: card!.id, why: '카드 이후 새 리뷰 FAIL 1건 · 무효' }]);
    expect(readReviewWaivers(w.stateRoot, HOLD, 42901)).toEqual([]);
  });

  test('a YES on a card whose FAIL was superseded by a newer FAIL is void and the new FAIL gets its own card', async () => {
    let failAt = FAIL_AT;
    const { w, id } = await cardWorld({ review: () => ({ ...SEC(), failAt }) });
    await tapAs(w, id, 'a:rd');
    failAt = new Date(NOW.getTime() + 60_000).toISOString();
    const r = await run(w);
    expect(r.signed).toEqual([]);
    expect(r.voided).toMatchObject([{ decision: id }]);
    expect(readReviewWaivers(w.stateRoot, HOLD, 42901)).toEqual([]);
    expect(r.escalated).toHaveLength(1);
  });

  test('an open card whose FAIL is superseded by a newer FAIL is voided before anyone answers, and a fresh card shows the new FAIL', async () => {
    let failAt = FAIL_AT;
    const { w, id } = await cardWorld({ review: () => ({ ...SEC(), failAt }) });
    failAt = new Date(NOW.getTime() - 60_000).toISOString();
    expect(Date.parse(failAt)).toBeLessThan(Date.parse(w.ledger.show(id).raisedAt!));
    const r = await run(w);
    expect(r.voided).toMatchObject([{ decision: id, why: 'A newer failed review superseded this card' }]);
    expect(r.escalated).toHaveLength(1);
    expect(w.ledger.list({ status: 'open' })[0]!.refs).toContain(`review-fail-at:${failAt}`);
  });

  test('an older open security card survives an unreadable review and is replaced after a newer FAIL', async () => {
    let failAt = FAIL_AT;
    let unreadable = true;
    const w = world({ review: () => unreadable ? null : { ...SEC(), failAt } });
    const card = w.ledger.raise({
      title: 'Security review',
      category: 'other',
      scqa: { s: 'Failed review', c: 'Open security finding' },
      options: [
        { key: 'a', label: 'Sign waiver', consequence: 'Waive the failed review' },
        { key: 'b', label: 'Return for fixes', consequence: 'Return the findings to the owner' },
      ],
      recommendation: { option: 'b', why: 'Fix the security finding' },
      raisedBy: { agent: POLICY.card.raisedBy },
      refs: [reviewWaiverRef(42901, H1)],
    });
    expect((await run(w)).voided).toEqual([]);
    expect(w.ledger.show(card.id).status).toBe('open');
    unreadable = false;
    expect((await run(w)).voided).toEqual([]);
    failAt = new Date(NOW.getTime() + 60_000).toISOString();
    const r = await run(w);
    expect(r.voided).toMatchObject([{ decision: card.id, why: 'A newer failed review superseded this card' }]);
    expect(r.escalated).toHaveLength(1);
    expect(w.ledger.list({ status: 'open' })[0]!.refs).toContain(`review-fail-at:${failAt}`);
  });

  test('a typed reason pending for one option never decides another option', async () => {
    const { w, id } = await cardWorld();
    await tapAs(w, id, 'a'); await tapAs(w, id, 'a:rx');
    await tapAs(w, id, '-');
    await tapAs(w, id, 'b');
    expect((await w.service.reasonReply(OWNER, id, 'typed for YES')).kind).toBe('refused');
    expect(w.ledger.show(id).status).toBe('open');
  });

  test('reply-as-reason: «기타 (답장으로 입력)» → the typed reply becomes the reason (owner private chat only)', async () => {
    const { w, id } = await cardWorld();
    await tapAs(w, id, 'a');
    expect((await tapAs(w, id, 'a:rx', '-100200300')).kind).toBe('refused');
    expect((await tapAs(w, id, 'a:rx')).kind).toBe('reason-requested');
    expect((await w.service.reasonReply(OWNER, id, '  리뷰어가 테스트 파일 이름만 문제 삼음  ')).kind).toBe('decided');
    expect(w.ledger.show(id).note).toBe('리뷰어가 테스트 파일 이름만 문제 삼음');
    expect((await run(w)).signed[0]!.reason).toBe('리뷰어가 테스트 파일 이름만 문제 삼음');
  });

  test('NO → chip reason → sent back with reason ⊕ findings · retried until the PR comment lands · card «반송됨»', async () => {
    const { w, id } = await cardWorld();
    await tapAs(w, id, 'b');
    expect((await tapAs(w, id, 'b:r0')).kind).toBe('decided');
    w.commentOk = false;
    expect((await run(w)).sentBack).toEqual([]);
    // A valid NO still being delivered is already an answer: a rationale arriving now never auto-waives that head.
    expect((await run(w)).waived).toEqual([]);
    w.commentOk = true;
    const r = await run(w);
    expect(r.sentBack).toEqual([{ pr: 42901, head: H1, decision: id, reason: '실결함 맞음 · 고쳐라' }]);
    expect(w.sentBack).toMatchObject([{ reason: '실결함 맞음 · 고쳐라', findings: ['[보안 4종] auth:bypass', 'Missing edge-case test for an empty list'] }]);
    expect(readReviewWaivers(w.stateRoot, HOLD, 42901)).toEqual([]);
    expect(readAudit(w.stateRoot, POLICY).find(a => a.outcome === 'sent-back')).toMatchObject({ actor: 'CROWN', reason: '실결함 맞음 · 고쳐라' });
    await w.service.tick();
    expect(w.transport.edits.at(-1)!.view.text).toContain('❌ 반송됨');
    expect((await run(w)).sentBack).toEqual([]);
  });

  test('non-CROWN callbacks are refused: another user · a group chat · no chat · a replayed (stale-nonce) button', async () => {
    const { w, id } = await cardWorld();
    const stale = `dec:${id}:a:n${nonceOf(w, id)}`;
    expect((await tapAs(w, id, 'a', '123456', '123456')).kind).toBe('refused');
    expect((await tapAs(w, id, 'a', '-100200300')).kind).toBe('refused');
    expect((await w.service.tap(OWNER, stale)).kind).toBe('refused');
    expect((await w.service.tap(OWNER, `dec:${id}:a`, { chatId: OWNER })).kind).toBe('refused'); // no nonce
    expect((await tapAs(w, id, 'a')).kind).toBe('reasons');
    // The tap rotated the nonce: the same callback again is a replay.
    expect(await w.service.tap(OWNER, stale, { chatId: OWNER })).toMatchObject({ kind: 'refused', reason: 'stale' });
    const chip = `dec:${id}:a:r0:n${nonceOf(w, id)}`;
    expect((await w.service.tap(OWNER, chip, { chatId: OWNER })).kind).toBe('decided');
    expect((await w.service.tap(OWNER, chip, { chatId: OWNER })).kind).toBe('closed');
    expect(parseTap(chip)).toMatchObject({ action: 'reason', key: 'a', reason: 0 });
  });

  test('head change → the card is void and the message is edited «head 바뀜 · 무효» · a YES tapped before the change signs nothing', async () => {
    const { w, id } = await cardWorld();
    w.prs = [pr(42901, H2)];
    expect((await run(w)).voided).toMatchObject([{ decision: id, why: 'head 바뀜 · 무효' }]);
    await w.service.tick();
    expect(w.transport.edits.at(-1)!.view.text).toContain('head 바뀜 · 무효');
    // A YES that lands between the tap and the next tick on a changed head is void, not a waiver.
    const two = await cardWorld();
    await tapAs(two.w, two.id, 'a'); await tapAs(two.w, two.id, 'a:r0');
    two.w.prs = [pr(42901, H2)];
    const r = await run(two.w);
    expect(r.signed).toEqual([]);
    expect(readReviewWaivers(two.w.stateRoot, HOLD, 42901)).toEqual([]);
    expect(readAudit(two.w.stateRoot, POLICY).map(a => a.outcome)).toContain('signature-void');
  });

  test('a NO tapped before a head change is void too (nothing sent back) · /decisions resend of a never-sent card carries a nonce that signs', async () => {
    const { w, id } = await cardWorld();
    await tapAs(w, id, 'b'); await tapAs(w, id, 'b:r0');
    w.prs = [pr(42901, H2)];
    const r = await run(w);
    expect(r.sentBack).toEqual([]);
    expect(r.voided).toMatchObject([{ decision: id }]);
    // A card raised while no card service ran: /decisions sends it with a fresh nonce.
    const fresh = world({ review: SEC });
    await run(fresh);
    const [card] = fresh.ledger.list({ status: 'open' });
    await fresh.service.listOpen(OWNER);
    expect((await tapAs(fresh, card!.id, 'a')).kind).toBe('reasons');
  });

  test('an answer that is not the CROWN\'s Telegram signature (agent decide) is refused without a fresh card', async () => {
    const { w, id } = await cardWorld();
    w.ledger.decide(id, 'a', { kind: 'auto', agent: 'TC', delegation: 'self' }, '과한 지적');
    const r = await run(w);
    expect(r.refused).toHaveLength(1);
    expect(readReviewWaivers(w.stateRoot, HOLD, 42901)).toEqual([]);
    expect(r.escalated).toEqual([]);
    expect(w.ledger.list({ status: 'all' })).toHaveLength(1);
  });

  test('unreadable delegation file and missing at wait fail-closed with zero cards', async () => {
    const w = world({ review: SEC });
    const missing = join(w.stateRoot, 'missing-delegation.yaml');
    const unread = await runReviewWaiver(w.ports, undefined, { policyPath: missing, root: join(w.stateRoot, 'graph-state') });
    expect(unread.status).toBe('waiting');
    expect(unread.escalated).toEqual([]);
    expect(unread.waived).toEqual([]);
    expect(unread.waiting[0]!.why).toContain('fail-closed:');
    expect(w.ledger.list({ status: 'all' })).toEqual([]);
    const noAt = join(w.stateRoot, 'no-at.yaml');
    writeFileSync(noAt, POLICY_TEXT.replace(/\n\s*granted_at:.*\n/, '\n'));
    expect(tryLoadReviewWaiverPolicy(noAt).ok).toBe(false);
    const dropped = await runReviewWaiver(w.ports, undefined, { policyPath: noAt, root: join(w.stateRoot, 'graph-state-2') });
    expect(dropped.status).toBe('waiting');
    expect(dropped.waiting[0]!.why).toContain('fail-closed:');
    expect(dropped.waiting[0]!.why).toMatch(/granted_at/);
    expect(dropped.escalated).toEqual([]);
    expect(w.ledger.list({ status: 'all' })).toEqual([]);
    expect(reviewWaiverLine(dropped)).toContain('fail-closed');
  });

  test('RED, missing, and unreadable receipts go to the landing ledger without cards', async () => {
    for (const receipt of [{ ...GREEN, status: 'RED' }, null, { ...GREEN, status: 'UNREADABLE' }]) {
      const w = world({ pregate: () => receipt });
      const r = await run(w);
      expect(r.escalated).toEqual([]);
      expect(r.repair).toHaveLength(1);
      expect((await run(w)).repair).toEqual([]);
      expect(readLedger(w.stateRoot)).toMatchObject([{
        pr: 42901, head: H1, event: 'review-waiver-repair',
        next: { owner: receipt?.status === 'RED' ? 'TC' : 'land-graph' },
      }]);
      await w.service.tick();
      expect(w.transport.sent).toEqual([]);
      expect(w.ledger.list({ status: 'all' })).toEqual([]);
    }
  });

  test('eligible delegation writes a template waiver and PR comment when classifications and the provider are unavailable', async () => {
    const w = world({
      comments: () => [{ ...RATIONALE, text: '[review-over-strict] This finding concerns the existing test.' }],
      callLLM: async () => { throw new Error('provider down'); },
    });
    const r = await run(w);
    expect(r.waived).toHaveLength(1);
    expect(r.repair).toEqual([]);
    expect(readReviewWaivers(w.stateRoot, HOLD, 42901)[0]).toMatchObject({ reasonSource: 'template' });
    expect(w.comments).toHaveLength(1);
    expect(w.comments[0]!.body).toContain('[Unclassified] Missing edge-case test');
    expect(w.ledger.list({ status: 'all' })).toEqual([]);
  });

  test('a manually withdrawn card stays closed until a newer FAIL on the same head', async () => {
    let failAt = FAIL_AT;
    const { w, id } = await cardWorld({ review: () => ({ ...SEC(), failAt }) });
    w.ledger.withdraw(id, 'Withdrawn by operator');
    expect((await run(w)).escalated).toEqual([]);
    expect(w.ledger.list({ status: 'all' })).toHaveLength(1);
    failAt = new Date(NOW.getTime() + 60_000).toISOString();
    w.set(new Date(NOW.getTime() + 120_000));
    expect((await run(w)).escalated).toHaveLength(1);
    expect(w.ledger.list({ status: 'open' })[0]!.refs).toContain(reviewWaiverRef(42901, H1, 1));
    expect((await run(w)).escalated).toEqual([]);
  });

  test('reminders are capped (YAML reminder_max) · ⏸ 나중에 sends the card again after snooze_min · 🔍 자세히 replies with the full detail', async () => {
    const { w, id } = await cardWorld();
    for (let h = 1; h <= 8; h++) { w.set(new Date(NOW.getTime() + h * 121 * 60_000)); await w.service.tick(); }
    expect(w.transport.notes.filter(n => n.startsWith('⏰ 미답 결정'))).toHaveLength(UI.reminderMax);
    const infoData = `dec:${id}:info:n${nonceOf(w, id)}`;
    const info = await w.service.tap(OWNER, infoData, { chatId: OWNER });
    expect(info).toMatchObject({ kind: 'info' });
    expect((await w.service.tap(OWNER, infoData, { chatId: OWNER })).kind).toBe('refused'); // replayed read-only button
    expect((info as { text: string }).text).toContain('diff 2 files changed');
    expect((info as { text: string }).text).toContain('Why an automatic waiver was unavailable');
    const sentBefore = w.transport.sent.length;
    expect((await tapAs(w, id, 'snooze')).kind).toBe('snoozed');
    await w.service.tick();
    expect(w.transport.sent.length).toBe(sentBefore);
    const later = NOW.getTime() + 8 * 121 * 60_000 + (UI.snoozeMin + 1) * 60_000;
    // A failed resend keeps the snooze and the old nonce (the card on screen still works) · retried on the next tick.
    const send = w.transport.send.bind(w.transport);
    const nonceBefore = nonceOf(w, id);
    w.transport.send = async () => null;
    w.set(new Date(later)); await w.service.tick();
    expect(nonceOf(w, id)).toBe(nonceBefore);
    w.transport.send = send;
    w.set(new Date(later + 60_000)); await w.service.tick();
    expect(w.transport.sent.length).toBe(sentBefore + 1);
    expect(nonceOf(w, id)).not.toBe(nonceBefore);
  });
});

// REVIEW-WAIVER-COLLECT-PREFILTER (12-06 · 대표 «리뷰 면제 틱은 중요 장치»): the live collect measured the admission (receipt identity =
// git per head) of every open PR — 219 PRs · 49 with any FAIL · collect 5m → 15m+ — while the land tick (which runs the waiver first)
// waited. Rationale comments written at 00:45Z were not read for 90 minutes.
describe('REVIEW-WAIVER-COLLECT-PREFILTER · collect measures only PRs with a FAIL', () => {
  const many = (w: World, n: number) => { w.prs = [pr(42901), ...Array.from({ length: n }, (_, i) => pr(50000 + i))]; };
  const counting = (w: World): number[] => {
    const seen: number[] = [];
    const inner = w.ports.admission;
    w.ports = { ...w.ports, admission: (p) => { seen.push(p.number); return inner(p); } };
    return seen;
  };

  test('218 PRs without a FAIL skip the admission · the FAIL PR with a rationale is still auto-waived in the same run', async () => {
    const w = world();
    many(w, 218);
    w.ports = { ...w.ports, hasFail: (n) => n === 42901 };
    const seen = counting(w);
    const r = await run(w);
    expect([...new Set(seen)]).toEqual([42901]);
    expect(r.waived.map(x => x.pr)).toEqual([42901]);
    expect(r.timing).toMatchObject({ prs: 219, measured: 1 });
    expect(typeof r.timing!.totalMs).toBe('number');
  });

  test('a FAIL PR without a rationale comment → repair to its owner (no card) · the others are not measured', async () => {
    const w = world({ comments: () => [] });
    many(w, 20);
    w.ports = { ...w.ports, hasFail: (n) => n === 42901 };
    const seen = counting(w);
    const r = await run(w);
    expect([...new Set(seen)]).toEqual([42901]);
    expect(r.waived).toEqual([]);
    expect(r.repair.map(x => x.pr)).toEqual([42901]);
    expect(w.ledger.list({ status: 'all' })).toHaveLength(0);
  });

  test('the head moved while the reason was drafted → no waiver for the old head (auto-waive-skipped) · judged again next run', async () => {
    const w = world();
    w.ports = { ...w.ports, hasFail: () => true, prNow: async (n) => (n === 42901 ? pr(42901, H2) : null) };
    const r = await run(w);
    expect(r.waived).toEqual([]);
    expect(readAudit(w.stateRoot, POLICY).map(x => x.outcome)).toContain('auto-waive-skipped');
    expect(readReviewWaivers(w.stateRoot, HOLD, 42901)).toEqual([]);
  });

  test('a PR whose old head FAILed and whose new head PASSed is still measured (hasFail = any head) · admitted, never waived or repaired', async () => {
    const w = world();
    w.prs = [pr(42901, H2), pr(50000)];
    w.ports = { ...w.ports, hasFail: (n) => n === 42901,
      // Real admission: FAIL on H1, PASS on the current head H2 (different PR-own diff).
      admission: (p) => reviewAdmission({ pr: p.number, head: p.head, title: p.title, labels: [], files: p.files, landHold: null,
        pregateSecurity: { status: 'REVIEW_REQUIRED', candidates: 2 },
        reviews: p.number === 42901 ? [{ head: H1, verdict: 'FAIL', reviewer: 'gpt-6.1-terra', at: FAIL_AT }, { head: H2, verdict: 'PASS', reviewer: 'gpt-6.1-terra', at: '2026-12-05T06:30:00Z' }] : [],
        waivers: [], carries: () => ({ same: false, unmeasured: false, reason: 'PR-own diff changed' }) }, HOLD) };
    const seen = counting(w);
    const r = await run(w);
    expect([...new Set(seen)]).toEqual([42901]);
    expect(w.ports.admission(w.prs[0]!)).toMatchObject({ admit: true });
    expect(r.waived).toEqual([]);
    expect(r.repair).toEqual([]);
  });

  test('a security-4 FAIL is still measured and never auto-waived under the prefilter (one card instead)', async () => {
    const w = world({ review: SEC });
    many(w, 30);
    w.ports = { ...w.ports, hasFail: (n) => n === 42901 };
    const seen = counting(w);
    const r = await run(w);
    expect([...new Set(seen)]).toEqual([42901]);
    expect(r.waived).toEqual([]);
    expect(readReviewWaivers(w.stateRoot, HOLD, 42901)).toEqual([]);
    expect(r.escalated.map(x => x.pr)).toEqual([42901]);
  });

  test('fail-open: an unreadable FAIL index (throws) or no port at all measures the admission as before', async () => {
    const w = world();
    many(w, 3);
    w.ports = { ...w.ports, hasFail: () => { throw new Error('index unreadable'); } };
    const seen = counting(w);
    await run(w);
    expect([...new Set(seen)].sort()).toEqual([42901, 50000, 50001, 50002]);
    const w2 = world();
    many(w2, 3);
    const seen2 = counting(w2);
    await run(w2);
    expect(new Set(seen2).size).toBe(4);
  });

  test('a run stuck behind the lock is named in the tick line (holder pid ⊕ minutes) · a slow run is named too', async () => {
    const w = world();
    const lock = join(w.stateRoot, dirname(POLICY.statePath), 'review-waiver.lock');
    mkdirSync(dirname(lock), { recursive: true });
    writeFileSync(lock, String(process.pid));
    const held = new Date(Date.now() - 17 * 60_000);
    utimesSync(lock, held, held);
    w.set(new Date());
    const r = await run(w);
    expect(r.status).toBe('locked');
    expect(r.lockHeld).toEqual({ pid: process.pid, ageMin: 17 });
    expect(reviewWaiverLine(r)).toContain(`pid ${process.pid} · 17m`);
    const slow = { ...r, status: 'done', lockHeld: undefined, timing: { prs: 219, measured: 219, collectMs: 900_000, totalMs: 960_000, slow: true } };
    expect(reviewWaiverLine(slow)).toContain('slow 16m (collect 900s · 219/219 PRs measured)');
    expect(reviewWaiverLine({ ...slow, timing: { prs: 219, measured: 49, collectMs: 20_000, totalMs: 30_000, slow: false } })).toBe('');
  });
});

// REVIEW-WAIVER-OWN-TICK (대표 12-06 10:5x) — ② the own tick ⊕ stale watch ⊕ the land tick reads only · ③ AI-drafted rationale.
const AUTO_POLICY = parseReviewWaiverPolicy(POLICY_TEXT.replace('auto_rationale: { enabled: false', 'auto_rationale: { enabled: true'));
describe('REVIEW-WAIVER-OWN-TICK · ③ no rationale → AI-drafted rationale → delegation waiver after the policy time', () => {
  test('first run posts one AI-drafted rationale (marker) and waits · +29 min waits · +30 min waives under the delegation', async () => {
    const w = world({ comments: () => [] });
    const r1 = await run(w, AUTO_POLICY);
    expect(r1.waived).toEqual([]);
    expect(r1.repair).toEqual([]);
    expect(w.comments).toHaveLength(1);
    expect(w.comments[0]!.body).toContain('[review-waiver:auto-rationale]');
    expect(w.comments[0]!.body).toContain('Security findings are never waived this way');
    expect(readAudit(w.stateRoot, AUTO_POLICY).map(a => a.outcome)).toEqual(['auto-rationale-posted']);
    w.set(new Date(NOW.getTime() + 29 * 60_000));
    const r2 = await run(w, AUTO_POLICY);
    expect(r2.waived).toEqual([]);
    expect(w.comments).toHaveLength(1); // posted once
    w.set(new Date(NOW.getTime() + 30 * 60_000));
    const r3 = await run(w, AUTO_POLICY);
    expect(r3.waived.map(x => x.pr)).toEqual([42901]);
    expect(readReviewWaivers(w.stateRoot, HOLD, 42901)).toMatchObject([{ head: H1, by: 'DELEGATION:CROWN-TEST-OVER-STRICT' }]);
    expect(readAudit(w.stateRoot, AUTO_POLICY).at(-1)).toMatchObject({ outcome: 'auto-waived', why: expect.stringContaining('근거 auto-rationale') });
  });

  test('the posted draft never counts as a human rationale (same account · marker excluded)', () => {
    const draftComment: RationaleFact = { at: '2026-12-05T06:40:00Z', author: 'claude-op', text: '[review-waiver:auto-rationale] [review-over-strict] 1. [over-strict] edge-case test only — no runtime path' };
    expect(pickRationale([draftComment], FAIL_AT, AUTO_POLICY)).toBeNull();
    expect(pickRationale([{ ...draftComment, text: draftComment.text.replace('[review-waiver:auto-rationale] ', '') }], FAIL_AT, AUTO_POLICY)).not.toBeNull();
  });

  test('a security-4 FAIL never gets a draft or a waiver — one card', async () => {
    const w = world({ comments: () => [], review: SEC });
    const r = await run(w, AUTO_POLICY);
    w.set(new Date(NOW.getTime() + 60 * 60_000));
    const r2 = await run(w, AUTO_POLICY);
    expect(w.comments.filter(c => c.body.includes('[review-waiver:auto-rationale]'))).toEqual([]);
    expect([...r.waived, ...r2.waived]).toEqual([]);
    expect(r.escalated.map(x => x.pr)).toEqual([42901]);
  });

  test('a failed comment post records nothing and is retried next run', async () => {
    const w = world({ comments: () => [] });
    w.commentOk = false;
    const r = await run(w, AUTO_POLICY);
    expect(r.waiting.some(x => x.why.includes('could not be posted'))).toBe(true);
    w.commentOk = true;
    await run(w, AUTO_POLICY);
    expect(w.comments).toHaveLength(1);
  });

  test('a FAIL still inside the rationale grace waits (no draft yet)', async () => {
    const w = world({ comments: () => [] });
    w.set(new Date(Date.parse(FAIL_AT) + 10 * 60_000));
    const r = await run(w, AUTO_POLICY);
    expect(w.comments).toEqual([]);
    expect(r.waiting.some(x => x.why.startsWith('Waiting for a rationale comment'))).toBe(true);
  });
});

describe('REVIEW-WAIVER-OWN-TICK · ② own tick ⊕ stale watch ⊕ land tick reads only', () => {
  const tickRoot = (w: World) => join(w.stateRoot, 'graph-state-tick');
  test('the own tick records each completed run · decides while a land tick holds the land lock', async () => {
    const w = world();
    // A heavy land tick is running (its own lock): the waiver has its own lock and decides anyway.
    mkdirSync(join(w.stateRoot, 'land-graph'), { recursive: true });
    writeFileSync(join(w.stateRoot, 'land-graph', 'land.lk'), String(process.pid));
    const { result, row } = await runReviewWaiverTick(w.ports, { policy: POLICY, root: tickRoot(w) });
    expect(result.waived.map(x => x.pr)).toEqual([42901]);
    expect(row).toMatchObject({ status: 'done', by: 'own-tick', counts: { waived: 1 } });
    expect(readReviewWaiverTick(w.stateRoot)?.completedAt).toBe(NOW.toISOString());
    expect(reviewWaiverDecisionAgeMin(w.stateRoot, new Date(NOW.getTime() + 4 * 60_000))).toBe(4);
  });

  test('stale watch: one channel line per stale episode · none while fresh · one recovery line', async () => {
    const w = world();
    const lines: string[] = [];
    const ch = (l: string) => { lines.push(l); };
    expect(watchReviewWaiver(w.stateRoot, POLICY, NOW, ch)).toMatchObject({ stale: true, ageMin: null, alarmed: true }); // never ran
    await runReviewWaiverTick(w.ports, { policy: POLICY, root: tickRoot(w) });
    expect(watchReviewWaiver(w.stateRoot, POLICY, new Date(NOW.getTime() + 10 * 60_000), ch)).toMatchObject({ stale: false, recovered: true });
    expect(watchReviewWaiver(w.stateRoot, POLICY, new Date(NOW.getTime() + 29 * 60_000), ch)).toMatchObject({ stale: false, alarmed: false, recovered: false });
    expect(watchReviewWaiver(w.stateRoot, POLICY, new Date(NOW.getTime() + 30 * 60_000), ch)).toMatchObject({ stale: true, ageMin: 30, alarmed: true });
    expect(watchReviewWaiver(w.stateRoot, POLICY, new Date(NOW.getTime() + 45 * 60_000), ch)).toMatchObject({ stale: true, alarmed: false });
    expect(lines).toHaveLength(3);
    expect(lines[2]).toContain('[기차 매니저 · 리뷰 면제 정지] 마지막 면제 판정 30분 전 (기준 30분)');
  });

  test('the land tick reads the fresh result · starts the own tick only while stale and never waits for it · never when fallback is off', async () => {
    const w = world();
    let starts = 0;
    const start = () => { starts++; };
    await runReviewWaiverTick(w.ports, { policy: POLICY, root: tickRoot(w) });
    const row = readReviewWaiverTick(w.stateRoot);
    const fresh = await landTickWaiverLine(w.stateRoot, new Date(NOW.getTime() + 3 * 60_000), start, { policy: POLICY });
    expect(starts).toBe(0);
    expect(fresh).toContain('auto-waived #42901');
    expect(fresh).toContain('3m ago');
    const later = new Date(NOW.getTime() + 40 * 60_000);
    const off = parseReviewWaiverPolicy(POLICY_TEXT.replace('land_tick_fallback: true', 'land_tick_fallback: false'));
    expect(await landTickWaiverLine(w.stateRoot, later, start, { policy: off })).toContain('stale (40m)');
    expect(starts).toBe(0);
    expect(await landTickWaiverLine(w.stateRoot, later, start, { policy: POLICY })).toBe('review-waiver: stale (40m) · own tick started in its own process');
    expect(starts).toBe(1);
    expect(readReviewWaiverTick(w.stateRoot)).toEqual(row); // the land tick decides nothing itself
    expect(await landTickWaiverLine(w.stateRoot, later, () => { throw new Error('no entry'); }, { policy: POLICY })).toContain('own tick did not start');
  });

  test('a locked run is not a decision: the row is not rewritten (a stuck holder ages into the alarm)', async () => {
    const w = world();
    await runReviewWaiverTick(w.ports, { policy: POLICY, root: tickRoot(w) });
    const before = readReviewWaiverTick(w.stateRoot);
    const lock = join(w.stateRoot, dirname(POLICY.statePath), 'review-waiver.lock');
    writeFileSync(lock, String(process.pid));
    w.set(new Date(NOW.getTime() + 60_000));
    const { result, row } = await runReviewWaiverTick(w.ports, { policy: POLICY, root: tickRoot(w) });
    expect(result.status).toBe('locked');
    expect(row).toBeNull();
    expect(readReviewWaiverTick(w.stateRoot)).toEqual(before);
  });

  test('a failed run is not a decision (the row stays · it ages into the alarm) · a completed run after an alarm posts the one recovery line', async () => {
    const w = world();
    const lines: string[] = [];
    const ch = (l: string) => { lines.push(l); };
    await runReviewWaiverTick(w.ports, { policy: POLICY, root: tickRoot(w) });
    const before = readReviewWaiverTick(w.stateRoot);
    const failing = { ...w.ports, listPrs: async () => { throw new Error('gh down'); } };
    w.set(new Date(NOW.getTime() + 31 * 60_000));
    const f = await runReviewWaiverTick(failing, { policy: POLICY, root: join(w.stateRoot, 'graph-state-fail'), channel: ch });
    expect(f.result.status).not.toBe('done');
    expect(f.row).toBeNull();
    expect(readReviewWaiverTick(w.stateRoot)).toEqual(before);
    expect(watchReviewWaiver(w.stateRoot, POLICY, new Date(NOW.getTime() + 31 * 60_000), ch)).toMatchObject({ stale: true, alarmed: true });
    const ok = await runReviewWaiverTick(w.ports, { policy: POLICY, root: join(w.stateRoot, 'graph-state-ok'), channel: ch });
    expect(ok.row).not.toBeNull();
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain('리뷰 면제 회복');
  });

  test('contract: the triggers and the KPI mirror the policy (one source · run.tick_every_min · run.stale_alarm_min)', () => {
    const shipped = loadReviewWaiverPolicy();
    const read = (p: string) => readFileSync(join(import.meta.dir, '../..', p), 'utf8');
    const tick = parseYaml(read('graphs/triggers/review-waiver.yaml')) as { loop: { trigger: { condition: { max_wait_min: number } } } };
    const absent = parseYaml(read('graphs/triggers/review-waiver-stale-absent.yaml')) as { loop: { trigger: { condition: { predicate: { within_min: number; source: { file: string } } } } } };
    const agent = parseYaml(read('graphs/loop-agents/train-manager/agent.yaml')) as { policies: Record<string, number>; kpis: { name: string }[] };
    expect(tick.loop.trigger.condition.max_wait_min).toBe(shipped.run.tickEveryMin);
    expect(absent.loop.trigger.condition.predicate.within_min).toBe(shipped.run.staleAlarmMin);
    expect(absent.loop.trigger.condition.predicate.source.file).toBe(`{stateRoot}/${REVIEW_WAIVER_TICK_FILE}`);
    expect(agent.policies.review_waiver_decision_age_max_min).toBe(shipped.run.staleAlarmMin);
    expect(agent.kpis.map(k => k.name)).toContain('review_waiver_decision_age_min');
    expect(read('graphs/policies/liaison-map.yaml')).toContain('review_waiver_decision_age_min: at_most');
    expect(shipped.autoRationale.enabled).toBe(true);
  });
});

// REVIEW-WAIVER-BUDGET (12-06 02:36Z): the first own-tick run measured 57 FAIL PRs at 3–12 s each and hit the 15-min recipe timeout
// in `waive` — no tick row. Scenes: a run never outlives its budget · deferred PRs go first next run · an unchanged admission is
// reused · a lock-blocked attempt is recorded at once.
describe('REVIEW-WAIVER-BUDGET · bounded run · fair order · admission cache · blocked attempt', () => {
  /** n FAIL PRs whose admission «costs» `costMs` on a fake wall clock · admission calls counted per PR. */
  const slow = (n: number, costMs: number, key: (p: PrInfo) => string | null = p => `${p.head}|k`) => {
    const w = world();
    w.prs = Array.from({ length: n }, (_, i) => pr(42901 + i));
    let wall = 0;
    const calls: number[] = [];
    const inner = w.ports.admission;
    w.ports = { ...w.ports, hasFail: () => true, clock: () => wall, admissionKey: key, admission: (p) => { calls.push(p.number); wall += costMs; return inner(p); } };
    return { w, calls, advance: (ms: number) => { wall += ms; } };
  };

  test('collect stops measuring at budget_sec · the deferred PRs are measured first next run · cached ones are not re-measured', async () => {
    const { w, calls } = slow(15, 10_000); // 15 PRs × 10 s · collect gets half of 120 s → 6 per run
    const r1 = await run(w);
    expect(r1.timing).toMatchObject({ measured: 6, cached: 0, deferred: { measure: 9 } });
    expect(reviewWaiverLine(r1)).toContain('budget: deferred measure 9');
    calls.splice(0);
    const r2 = await run(w);
    expect(r2.timing).toMatchObject({ measured: 6, cached: 6, deferred: { measure: 3 } }); // the deferred went first · the measured were reused
    const r3 = await run(w);
    expect(r3.timing).toMatchObject({ measured: 3, cached: 12, deferred: { measure: 0 } });
  });

  test('the cache holds only while the key is unchanged and younger than admission_cache_min', async () => {
    let k = 'a';
    const { w, calls } = slow(1, 0, () => k);
    expect((await run(w)).timing).toMatchObject({ measured: 1, cached: 0 });
    expect((await run(w)).timing).toMatchObject({ measured: 0, cached: 1 }); // same key → reused (settle/waive still read live)
    calls.splice(0);
    k = 'b'; // a new review or waiver changes the fingerprint
    const r = await run(w);
    expect(r.timing).toMatchObject({ measured: 1, cached: 0 });
    calls.splice(0);
    w.set(new Date(NOW.getTime() + 31 * 60_000));
    expect((await run(w)).timing).toMatchObject({ measured: 1, cached: 0 }); // too old → measured again
  });

  test('no key (port absent or null) → never cached (old behaviour)', async () => {
    const { w } = slow(2, 0, () => null);
    await run(w);
    expect((await run(w)).timing).toMatchObject({ measured: 2, cached: 0 });
  });

  test('judge stops at the budget too · the unjudged go first next run', async () => {
    const w = world();
    w.prs = Array.from({ length: 5 }, (_, i) => pr(42901 + i));
    let wall = 0;
    const judged: number[] = [];
    w.ports = { ...w.ports, hasFail: () => true, clock: () => wall, comments: async (n) => { judged.push(n); wall += 50_000; return []; } };
    const r1 = await run(w);
    expect(r1.timing!.deferred!.judge).toBe(2); // 3 judged (50 s each) before 120 s
    const firstRound = judged.splice(0);
    await run(w);
    expect(judged.slice(0, 2).every(n => !firstRound.includes(n))).toBe(true);
  });

  test('collect spending its whole share never starves judge: every run judges ≥ 1 · re-measuring after the TTL still decides (multi-tick)', async () => {
    const { w, advance } = slow(40, 30_000); // 40 FAIL PRs × 30 s: collect alone could eat any budget
    const decided = new Set<number>();
    for (let tick = 0; tick < 24; tick++) {
      w.set(new Date(NOW.getTime() + tick * 5 * 60_000)); // a run every 5 min · the 30-min cache TTL expires on the way
      const r = await run(w);
      for (const x of r.waived) decided.add(x.pr);
      advance(1);
    }
    expect(decided.size).toBe(40); // every FAIL PR reached its decision
  }, 120_000);

  test('completed ticks append run rows and preserve the latest snapshot', async () => {
    const w = world();
    for (let i = 0; i < 3; i++) {
      w.set(new Date(NOW.getTime() + i * 5 * 60_000));
      await runReviewWaiverTick(w.ports, { policy: POLICY, root: join(w.stateRoot, `g${i}`) });
    }
    const rows = readFileSync(join(w.stateRoot, 'land-graph/review-waiver-ticks.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(rows.map(row => [row.kind, row.status, row.at])).toEqual([
      ['run', 'done', '2026-12-05T07:00:00.000Z'],
      ['run', 'done', '2026-12-05T07:05:00.000Z'],
      ['run', 'done', '2026-12-05T07:10:00.000Z'],
    ]);
    const { kind: _kind, ...last } = rows[2];
    expect(readReviewWaiverTick(w.stateRoot)).toEqual(last);
  });

  test('a lock-blocked tick records a «blocked» attempt at once and leaves the tick row alone', async () => {
    const w = world();
    const lock = join(w.stateRoot, dirname(POLICY.statePath), 'review-waiver.lock');
    mkdirSync(dirname(lock), { recursive: true });
    writeFileSync(lock, String(process.pid));
    w.set(new Date());
    const { result, row } = await runReviewWaiverTick(w.ports, { policy: POLICY, root: join(w.stateRoot, 'g') });
    expect(result.status).toBe('locked');
    expect(row).toBeNull();
    expect(readReviewWaiverTick(w.stateRoot)).toBeNull();
    expect(readReviewWaiverAttempt(w.stateRoot)).toMatchObject({ status: 'blocked', holder: { pid: process.pid } });
    expect(readReviewWaiverAttempt(w.stateRoot)!.why).toContain(`pid ${process.pid}`);
  });

  test('REVIEW-WAIVER-RACE-AI-FALLBACK-1: card FAIL vs current FAIL ordering governs eligibility (not raisedAt) and AI error keeps untagged template delegation', async () => {
    const newerPreRaiseFail = new Date(NOW.getTime() - 5 * 60_000).toISOString();
    let failAt = FAIL_AT;
    const { w, id: firstId } = await cardWorld({
      review: () => ({ ...SEC(), failAt }),
      callLLM: async () => { throw new Error('provider outage'); },
    });
    expect(Date.parse(newerPreRaiseFail)).toBeLessThan(Date.parse(w.ledger.show(firstId).raisedAt!));
    await tapAs(w, firstId, 'a:rd');
    failAt = newerPreRaiseFail;
    const superseded = await run(w);
    expect(superseded.signed).toEqual([]);
    expect(superseded.voided).toMatchObject([{ decision: firstId }]);
    const secondCard = w.ledger.list({ status: 'open' })[0]!;
    expect(secondCard.refs).toContain(`review-fail-at:${newerPreRaiseFail}`);

    await w.service.tick();
    await tapAs(w, secondCard.id, 'a:rd');
    const signed = await run(w);
    expect(signed.signed).toHaveLength(1);
    expect(readReviewWaivers(w.stateRoot, HOLD, 42901)).toHaveLength(1);

    const eligiblePr = 42902;
    const w2 = world({
      prs: [pr(eligiblePr)],
      comments: () => [{ ...RATIONALE, text: '[review-over-strict] Untouched existing behavior without class tags.' }],
      callLLM: async () => { throw new Error('provider outage'); },
    });
    const delegated = await run(w2);
    expect(delegated.waived).toHaveLength(1);
    expect(delegated.repair).toEqual([]);
    expect(readReviewWaivers(w2.stateRoot, HOLD, eligiblePr)).toMatchObject([{ pr: eligiblePr, reasonSource: 'template' }]);
    expect(w2.comments[0]!.body).toContain('[Unclassified] Missing edge-case test for an empty list');
  });
});

// REVIEW-DISPOSITION-CARRY-FORWARD 1차 · REVIEW-WAIVER-FRESH-HEAD (audit 12-11 §3 ⑧ · 대표 12-13 15:5x): dispositions are filed under
// pr@ownDiffId (the identity door) — a main-merge-only head keeps the open card and the YES; an own-diff change does not.
describe('REVIEW-WAIVER-FRESH-HEAD · dispositions keyed by the PR-own diff', () => {
  const H3 = '3333333333333333333333333333333333333333';
  // The door's identity keys (kit/receipt-identity identityKey · equal iff the door's `same`).
  const ID_A = `lines:${'a'.repeat(64)}`;
  const ID_B = `lines:${'b'.repeat(64)}`;
  /** H1 and H2 hold the same PR-own change (H2 merged main) · H3 is an own-diff change. */
  const byDiff = (_n: number, h: string) => (h === H1 || h === H2 ? ID_A : h === H3 ? ID_B : null);

  test('a main-merge-only head keeps the open card (no void · no second card) and the YES is written for the current head', async () => {
    const { w, id } = await cardWorld({ review: SEC, carried: true });
    w.ports.ownDiffId = byDiff;
    w.prs = [pr(42901, H2)];
    const moved = await run(w);
    expect(moved.voided).toEqual([]);
    expect(moved.escalated).toEqual([]);
    expect(w.ledger.list({ status: 'open' }).map(e => e.id)).toEqual([id]);
    await tapAs(w, id, 'a'); await tapAs(w, id, 'a:r0');
    const r = await run(w);
    expect(r.signed).toMatchObject([{ pr: 42901, decision: id }]);
    expect(readReviewWaivers(w.stateRoot, HOLD, 42901)).toMatchObject([{ head: H2, by: 'CROWN', via: 'telegram', evidence: { signedHead: H1, carriedVia: 'own-diff', ownDiffId: ID_A } }]);
    expect(readAudit(w.stateRoot, POLICY).map(a => a.outcome)).toContain('signature-carried');
  });

  test('an own-diff change still voids the card (the signature named the old change)', async () => {
    const { w, id } = await cardWorld({ review: SEC, carried: true });
    w.ports.ownDiffId = byDiff;
    w.prs = [pr(42901, H3)];
    expect((await run(w)).voided).toMatchObject([{ decision: id, why: 'head 바뀜 · 무효' }]);
  });

  test('an unmeasured identity keeps the old pr:head rule (fail closed): the card is voided on any head change', async () => {
    const { w, id } = await cardWorld({ review: SEC, carried: true });
    w.ports.ownDiffId = () => null;
    w.prs = [pr(42901, H2)];
    expect((await run(w)).voided).toMatchObject([{ decision: id }]);
  });

  test('#45150: the current head unreadable → the repair is held (no row for a head the PR may have left)', async () => {
    const w = world({ pregate: () => null });
    w.ports.prNow = async () => null;
    const r = await run(w);
    expect(r.repair).toEqual([]);
    expect(r.waiting).toContainEqual(expect.objectContaining({ pr: 42901, why: expect.stringContaining('current head unreadable') }));
    expect(readLedger(w.stateRoot).filter(x => x.event === 'review-waiver-repair')).toEqual([]);
  });

  test('the repair row names the head the PR carries now when it moved to the same PR-own diff', async () => {
    const w = world({ pregate: () => null });
    w.ports.ownDiffId = byDiff;
    w.ports.prNow = async () => pr(42901, H2);
    expect((await run(w)).repair).toMatchObject([{ pr: 42901, head: H2 }]);
    expect(readLedger(w.stateRoot)).toMatchObject([{ pr: 42901, head: H2, event: 'review-waiver-repair', patch_id: ID_A }]);
  });

  test('upgrade: an AI rationale posted under the legacy pr:head key on A still answers B of the same diff (no second post)', async () => {
    const AUTO = parseReviewWaiverPolicy(POLICY_TEXT.replace("auto_rationale: { enabled: false", "auto_rationale: { enabled: true"));
    const w = world({ comments: () => [], carried: true, prs: [pr(42901, H2)] });
    w.ports.ownDiffId = byDiff;
    const postedAt = new Date(NOW.getTime() - 60 * 60_000).toISOString();
    const text = `${AUTO.autoRationale.marker} No rationale comment was written for the failed review of ${H1.slice(0, 12)}.\n1. [Overly strict] [over-strict] edge-case test only`;
    mkdirSync(join(w.stateRoot, 'land-graph'), { recursive: true });
    writeFileSync(join(w.stateRoot, AUTO.statePath), JSON.stringify({ settled: {}, mailed: {}, finished: {}, autoRationale: { [`42901:${H1}:${FAIL_AT}`]: { at: postedAt, text } } }));
    const r = await run(w, AUTO);
    expect(w.comments.filter(c => c.body.includes(AUTO.autoRationale.marker))).toEqual([]);
    expect(r.waiting.map(x => x.why).join(' ')).not.toContain('AI-drafted rationale posted ·');
  });

  test('#45150: a repair row is never written for a head the PR already left (fresh read before the row)', async () => {
    const w = world({ pregate: () => null });
    const moved = pr(42901, H3);
    w.ports.prNow = async () => moved;
    const r = await run(w);
    expect(r.repair).toEqual([]);
    expect(r.waiting).toContainEqual(expect.objectContaining({ pr: 42901, head: H1, why: expect.stringContaining('head moved to 333333333333') }));
    expect(readLedger(w.stateRoot).filter(x => x.event === 'review-waiver-repair')).toEqual([]);
  });

  test('a repair row carries the PR-own diff id and a main-merge-only head does not write it again', async () => {
    const w = world({ pregate: () => null });
    w.ports.ownDiffId = byDiff;
    expect((await run(w)).repair).toHaveLength(1);
    expect(readLedger(w.stateRoot)).toMatchObject([{ pr: 42901, head: H1, event: 'review-waiver-repair', patch_id: ID_A }]);
    w.prs = [pr(42901, H2)];
    w.ports.admission = () => ({ admit: false, cls: 'review-fail', why: 'carried FAIL', carried: { kind: 'review-fail', fromHead: H1, patchId: ID_A, via: 'patch-id' } }) as ReviewAdmission;
    expect((await run(w)).repair).toEqual([]);
    // The carry is observable once: one `repair-carried` audit row (H1 → H2) · no second row on the next run.
    expect(readAudit(w.stateRoot, POLICY).filter(a => a.outcome === 'repair-carried')).toMatchObject([{ pr: 42901, head: H2, from_head: H1, to_head: H2 }]);
    await run(w);
    expect(readAudit(w.stateRoot, POLICY).filter(a => a.outcome === 'repair-carried')).toHaveLength(1);
  });

  test('an upgrade carries a legacy repair row across a main merge', async () => {
    const w = world({ pregate: () => null, carried: true });
    expect((await run(w)).repair).toMatchObject([{ pr: 42901, head: H1 }]);
    w.ports.ownDiffId = byDiff;
    w.prs = [pr(42901, H2)];
    expect((await run(w)).repair).toEqual([]);
    expect(readLedger(w.stateRoot).filter(row => row.event === 'review-waiver-repair').map(row => row.head)).toEqual([H1]);
  });
});
