// LAND-REVIEW-WAIVER-DELEGATION — SimKit evidence for PR #42853:
//   1. Non-security review FAIL + active CROWN delegation + pregate GREEN + rationale + same diff
//      → landing graph auto-waives as DELEGATION:<id>, writes audit row, admits PR head, sends daily summary.
//   2. Security-category review FAIL → Telegram YES/NO card on CROWN decision platform:
//      - YES = CROWN signature bound to that exact head (never carries to another head)
//      - NO = returned to PR owner with reason & findings (no waiver)
//      - Head change = open card voided («head 바뀜 · 무효») & pending YES invalidated (no waiver)
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  appendCardStatus,
  CARD_V2_REF,
  CROWN_SIGN_PRIVATE_REF,
  DecisionCardService,
  type CardRef,
  type CardTransport,
  type CardView,
  type DecisionCardUi,
} from '../../../decisions/decision-cards.js';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import {
  loadReviewHoldPolicy,
  parseReviewHoldPolicy,
  readReviewWaivers,
  reviewAdmission,
} from '../../../land-graph/review-hold.js';
import {
  loadReviewWaiverPolicy,
  parseReviewWaiverPolicy,
  readAudit,
  reviewWaiverRef,
  runReviewWaiver,
  type PregateFact,
  type RationaleFact,
  type ReviewFact,
  type ReviewWaiverPorts,
} from '../../../land-graph/review-waiver.js';
import type { SimWorldScenario } from '../types.js';

const PR_AUTO = 42853;
const PR_SECURITY_YES = 42854;
const PR_SECURITY_NO = 42855;
const PR_SECURITY_OPEN_VOID = 42856;
const PR_SECURITY_TAPPED_VOID = 42857;
const REVIEWER_ID = 'sim-reviewer-1';

function buildPolicyYaml(grantedIso: string, validUntilIso: string): string {
  return `
version: 1
delegations:
  - id: crown-sim-over-strict
    granted_by: CROWN
    granted_at: '${grantedIso}'
    directive: 'crown-directive sim over-strict'
    approval: 'crown-directive sim telegram yes/no'
    expires_at: '${validUntilIso}'
    scope: { functional_must_fix: true, security4_path_contact: true }
require:
  pregate_status: [GREEN, LIGHT_PASS, LIGHT_PASS_NOT_FULL_GATE]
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
}

const HOLD_TEXT = `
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
`;

const H1 = 'a'.repeat(40);
const H2 = 'b'.repeat(40);
const OWNER = '777001';
const FAIL_AT = '2026-12-05T06:00:00Z';
const T0 = new Date('2026-12-05T07:00:00Z'); // 16:00 KST
const UI: DecisionCardUi = { snoozeMin: 60, reminderEveryMin: 120, reminderMax: 2, batchMin: 2, nonceHex: 8 };

class FakeTelegramTransport implements CardTransport {
  readonly platform = 'telegram' as const;
  readonly sent: Array<{ chat: string; view: CardView }> = [];
  readonly edits: Array<{ ref: CardRef; view: CardView }> = [];
  readonly notes: string[] = [];
  async ownerChats(): Promise<string[]> { return [OWNER]; }
  async send(chat: string, view: CardView): Promise<CardRef | null> {
    this.sent.push({ chat, view });
    return { chat, message: String(8000 + this.sent.length) };
  }
  async edit(ref: CardRef, view: CardView): Promise<void> { this.edits.push({ ref, view }); }
  async notify(_chat: string, text: string): Promise<void> { this.notes.push(text); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'LAND-REVIEW-WAIVER-DELEGATION',
    title: 'Non-security review FAIL auto-waives with DELEGATION:<id>, audit row, and daily summary; security-4 FAIL raises Telegram YES/NO card (YES=head-bound CROWN sign, NO=owner return, head-change=void)',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'land-review-waiver-delegation');
      const policyDir = join(root, 'state');
      mkdirSync(policyDir, { recursive: true });

      const shippedPolicy = loadReviewWaiverPolicy();
      const shippedHold = loadReviewHoldPolicy();
      const policyText = buildPolicyYaml('2026-12-05T02:43:00Z', new Date(T0.getTime() + 30 * 86_400_000).toISOString());
      const policy = parseReviewWaiverPolicy(policyText);
      const hold = parseReviewHoldPolicy(HOLD_TEXT, { delegationsText: policyText });

      let now = T0;
      let nonce = 0;
      const ledger = new DecisionLedger({
        stateDir: join(root, 'decisions'),
        now: () => now,
        resolveVersion: () => ({ released: '0.4.6', dev: '0.4.7-dev.0' }) as never,
      });
      const transport = new FakeTelegramTransport();
      const service = new DecisionCardService({
        transport,
        ownerIds: [OWNER],
        ledger,
        now: () => now,
        signer: null,
        ui: UI,
        nonce: () => (++nonce).toString(16).padStart(8, '0'),
        pendingQuestions: () => ({ ok: true, questions: [] }) as never,
      });

      const mkPr = (n: number, head = H1): PrInfo => ({
        number: n,
        head,
        base: 'main',
        draft: false,
        state: 'OPEN',
        title: `sim pr ${n}`,
        author: 'TC',
        files: ['src/land-graph/sample.ts'],
      });
      let prs: PrInfo[] = [
        mkPr(PR_AUTO),
        mkPr(PR_SECURITY_YES),
        mkPr(PR_SECURITY_NO),
        mkPr(PR_SECURITY_OPEN_VOID),
        mkPr(PR_SECURITY_TAPPED_VOID),
      ];

      const reviews = new Map<number, ReviewFact>([
        [PR_AUTO, { securityFindings: [], mustFix: ['Missing edge-case test for empty list'], reviewer: REVIEWER_ID, failAt: FAIL_AT }],
        [PR_SECURITY_YES, { securityFindings: ['auth-bypass: missing token signature check'], mustFix: [], reviewer: REVIEWER_ID, failAt: FAIL_AT }],
        [PR_SECURITY_NO, { securityFindings: ['xss: unsanitized HTML render'], mustFix: ['Also missing unit test'], reviewer: REVIEWER_ID, failAt: FAIL_AT }],
        [PR_SECURITY_OPEN_VOID, { securityFindings: ['secret-leak: raw token in log'], mustFix: [], reviewer: REVIEWER_ID, failAt: FAIL_AT }],
        [PR_SECURITY_TAPPED_VOID, { securityFindings: ['rce: unquoted shell arg'], mustFix: [], reviewer: REVIEWER_ID, failAt: FAIL_AT }],
      ]);

      const comments: Array<{ pr: number; body: string }> = [];
      const sentBack: Array<{ pr: number; head: string; reason: string; findings: readonly string[] }> = [];
      const digests: string[] = [];
      let carrySameDiff = false;

      const cardMessage = (id: string): string | null => {
        try {
          const s = JSON.parse(readFileSync(join(ledger.path, '..', 'cards-telegram.json'), 'utf8')) as {
            cards: Record<string, { refs: CardRef[] }>;
          };
          return s.cards[id]?.refs[0]?.message ?? null;
        } catch {
          return null;
        }
      };

      const ports: ReviewWaiverPorts = {
        now: () => now,
        stateRoot: policyDir,
        listPrs: async () => prs,
        admission: (p) => reviewAdmission({
          pr: p.number,
          head: p.head,
          title: p.title,
          labels: [],
          files: p.files,
          landHold: null,
          pregateSecurity: { status: 'REVIEW_REQUIRED', candidates: 1 },
          reviews: [{ head: H1, verdict: 'FAIL', reviewer: REVIEWER_ID, at: FAIL_AT }],
          waivers: readReviewWaivers(policyDir, hold, p.number),
          carries: () => (carrySameDiff ? { same: true, via: 'patch-id', patchId: 'p'.repeat(40) } : { same: false, unmeasured: false, reason: 'PR-own diff changed' }),
          now: now.getTime(), // the scene's own clock (12-05/06) · inside the 11-03 absence delegation
        }, hold),
        pregate: (p): PregateFact => ({ status: 'LIGHT_PASS_NOT_FULL_GATE', head: p.head, carried: false }),
        review: (n) => reviews.get(n) ?? null,
        securityPathContact: () => false,
        comments: async (n): Promise<RationaleFact[]> => (n === PR_AUTO
          ? [{ at: '2026-12-05T06:15:00Z', author: 'joosung80', url: `https://example.test/pull/${n}#c1`, text: '[review-over-strict]\n1. [over-strict] edge-case test only — no runtime path changed' }]
          : []),
        comment: async (n, body) => { comments.push({ pr: n, body }); return true; },
        prState: async () => 'OPEN',
        prNow: async (n) => prs.find(p => p.number === n) ?? null,
        prUrl: (n) => `https://example.test/pull/${n}`,
        diffStats: () => '1 file changed, 5 insertions(+)',
        ledger,
        cardMessage,
        cardStatus: (id, line) => appendCardStatus(dirname(dirname(ledger.path)), id, line, now),
        crownIds: () => [OWNER],
        sendBack: async (p, head, reason, findings, _id, so) => {
          if (so.comment) sentBack.push({ pr: p.number, head, reason, findings });
          return { mailed: so.mail, commented: true };
        },
        digest: async (text) => { digests.push(text); return true; },
        reviewHoldPolicy: () => hold,
        callLLM: null,
      };

      const nonceOf = (id: string): string => (
        JSON.parse(readFileSync(join(ledger.path, '..', 'cards-telegram.json'), 'utf8')) as {
          cards: Record<string, { nonce: string }>;
        }
      ).cards[id]!.nonce;
      const tapAs = (id: string, tail: string, chat = OWNER, user = OWNER) =>
        service.tap(user, `dec:${id}:${tail}:n${nonceOf(id)}`, { chatId: chat });

      // Tick 1: auto-waive PR_AUTO, escalate all 4 security PRs to Telegram YES/NO cards
      const r1 = await runReviewWaiver(ports, policy, { root: join(root, 'graph-1') });
      await service.tick();

      const cardFor = (n: number) => ledger.list({ status: 'all' }).find(e => e.refs?.includes(`pr:${n}`));
      const cardYes = cardFor(PR_SECURITY_YES);
      const cardNo = cardFor(PR_SECURITY_NO);
      const cardOpenVoid = cardFor(PR_SECURITY_OPEN_VOID);
      const cardTappedVoid = cardFor(PR_SECURITY_TAPPED_VOID);

      // Unauthorized group chat tap must be refused; CROWN private chat taps YES for PR_SECURITY_YES, NO for PR_SECURITY_NO, YES for PR_SECURITY_TAPPED_VOID
      const groupTap = cardYes ? await tapAs(cardYes.id, 'a', '-100999', OWNER) : null;
      if (cardYes) {
        await tapAs(cardYes.id, 'a');
        await tapAs(cardYes.id, 'a:r0');
      }
      if (cardNo) {
        await tapAs(cardNo.id, 'b');
        await tapAs(cardNo.id, 'b:r0');
      }
      if (cardTappedVoid) {
        await tapAs(cardTappedVoid.id, 'a');
        await tapAs(cardTappedVoid.id, 'a:r0');
      }

      // Move head to H2 for both void-test PRs before Tick 2
      prs = prs.map(p => (p.number === PR_SECURITY_OPEN_VOID || p.number === PR_SECURITY_TAPPED_VOID ? mkPr(p.number, H2) : p));

      // Tick 2: settle YES (PR_SECURITY_YES), NO (PR_SECURITY_NO), open head-change void (PR_SECURITY_OPEN_VOID), tapped head-change void (PR_SECURITY_TAPPED_VOID)
      now = new Date('2026-12-05T07:05:00Z');
      const r2 = await runReviewWaiver(ports, policy, { root: join(root, 'graph-2') });
      await service.tick();

      // Verify head-exact binding: even with patch-id carry enabled, Telegram CROWN signature for PR_SECURITY_YES on H1 does NOT admit H2
      carrySameDiff = true;
      const yesOnH1 = ports.admission(mkPr(PR_SECURITY_YES, H1));
      const yesOnH2 = ports.admission(mkPr(PR_SECURITY_YES, H2));
      carrySameDiff = false;

      // Tick 3: next KST day after digest hour (09:30 KST = 00:30Z) → daily digest sent once with PR_AUTO
      prs = [];
      now = new Date('2026-12-06T00:30:00Z');
      const r3 = await runReviewWaiver(ports, policy, { root: join(root, 'graph-3') });
      now = new Date('2026-12-06T01:00:00Z');
      const r4 = await runReviewWaiver(ports, policy, { root: join(root, 'graph-4') });

      const audit = readAudit(policyDir, policy);
      const autoWaivers = readReviewWaivers(policyDir, hold, PR_AUTO);
      const yesWaivers = readReviewWaivers(policyDir, hold, PR_SECURITY_YES);
      const noWaivers = readReviewWaivers(policyDir, hold, PR_SECURITY_NO);
      const openVoidWaivers = readReviewWaivers(policyDir, hold, PR_SECURITY_OPEN_VOID);
      const tappedVoidWaivers = readReviewWaivers(policyDir, hold, PR_SECURITY_TAPPED_VOID);

      ctx.recorder.event('land-review-waiver-delegation:summary', {
        r1: { status: r1.status, path: r1.path, waived: r1.waived.map(w => w.pr), escalated: r1.escalated.map(e => e.pr) },
        r2: { status: r2.status, signed: r2.signed.map(s => s.pr), sentBack: r2.sentBack.map(s => s.pr), voided: r2.voided.map(v => v.pr) },
        r3Digest: r3.digest,
        r4Digest: r4.digest,
      });
      ctx.recorder.event('simkit.metric', {
        tasks: 5,
        completed: (r1.waived.length === 1 ? 1 : 0) + (r2.signed.length === 1 ? 1 : 0) + (r2.sentBack.length === 1 ? 1 : 0) + (r2.voided.length >= 2 ? 1 : 0) + (digests.length === 1 ? 1 : 0),
        hints: 0,
      });

      const problems = [
        // Shipped policies
        !shippedPolicy.delegations.some(d => d.id === 'crown-1205-1143-over-strict') ? 'shipped delegation policy missing crown-1205-1143-over-strict' : '',
        shippedHold.delegatedActorPrefix !== 'DELEGATION:' ? 'shipped land-review-hold missing DELEGATION: prefix' : '',
        !shippedHold.headExactVia.includes('telegram') ? 'shipped land-review-hold missing telegram in head_exact_via' : '',
        // Path 1: non-security FAIL auto-waived via landing graph
        r1.status !== 'done' ? `tick 1 status ${r1.status}` : '',
        r1.waived.map(w => w.pr).join(',') !== String(PR_AUTO) ? `expected only PR ${PR_AUTO} auto-waived, got [${r1.waived.map(w => w.pr).join(',')}]` : '',
        !autoWaivers.some(w => w.head === H1 && w.by === 'DELEGATION:CROWN-SIM-OVER-STRICT' && w.via === 'policy' && w.ref === 'crown-sim-over-strict')
          ? `PR ${PR_AUTO}: missing DELEGATION:<id> waiver row` : '',
        !audit.some(a => a.pr === PR_AUTO && a.head === H1 && a.actor === 'delegation:crown-sim-over-strict' && a.outcome === 'auto-waived')
          ? `PR ${PR_AUTO}: missing auto-waived audit row` : '',
        !ports.admission(mkPr(PR_AUTO, H1))?.admit ? `PR ${PR_AUTO}: admission still refuses after DELEGATION waiver` : '',
        !comments.some(c => c.pr === PR_AUTO && c.body.includes('standing delegation')) ? `PR ${PR_AUTO}: missing PR comment` : '',
        cardFor(PR_AUTO) ? `PR ${PR_AUTO}: auto-waived PR unexpectedly received a decision card` : '',
        // Daily summary
        r3.digest?.sent !== true || r3.digest?.count !== 1 ? `daily digest expected {sent:true, count:1}, got ${JSON.stringify(r3.digest)}` : '',
        digests.length !== 1 || !digests[0]!.includes(`#${PR_AUTO}`) ? `daily digest missing #${PR_AUTO} or duplicated (${digests.length})` : '',
        // Path 2: security FAIL → Telegram YES/NO card
        !cardYes || !cardYes.refs?.includes(CROWN_SIGN_PRIVATE_REF) || !cardYes.refs?.includes(CARD_V2_REF)
          ? `PR ${PR_SECURITY_YES}: missing v2 private CROWN card` : '',
        groupTap?.kind !== 'refused' ? 'group chat tap was not refused' : '',
        transport.sent.length < 4 ? `expected 4 Telegram cards sent, got ${transport.sent.length}` : '',
        // YES = CROWN signature bound to that head
        r2.signed.map(s => s.pr).join(',') !== String(PR_SECURITY_YES) ? `expected PR ${PR_SECURITY_YES} signed, got [${r2.signed.map(s => s.pr).join(',')}]` : '',
        !yesWaivers.some(w => w.head === H1 && w.by === 'CROWN' && w.via === 'telegram') ? `PR ${PR_SECURITY_YES}: missing CROWN telegram waiver row` : '',
        !audit.some(a => a.pr === PR_SECURITY_YES && a.outcome === 'crown-signed' && a.actor === 'CROWN' && a.via === 'telegram')
          ? `PR ${PR_SECURITY_YES}: missing crown-signed audit row` : '',
        !yesOnH1?.admit || yesOnH1.via !== 'waiver' ? `PR ${PR_SECURITY_YES}: H1 not admitted after CROWN sign` : '',
        yesOnH2?.admit !== false || yesOnH2.cls !== 'review-fail' ? `PR ${PR_SECURITY_YES}: Telegram CROWN waiver carried to H2` : '',
        // NO = returned to owner
        r2.sentBack.map(s => s.pr).join(',') !== String(PR_SECURITY_NO) ? `expected PR ${PR_SECURITY_NO} sentBack, got [${r2.sentBack.map(s => s.pr).join(',')}]` : '',
        noWaivers.length !== 0 ? `PR ${PR_SECURITY_NO}: NO decision wrote a waiver row` : '',
        !sentBack.some(s => s.pr === PR_SECURITY_NO && s.head === H1 && s.reason === '실결함 맞음 · 고쳐라' && s.findings.some(f => f.includes('xss: unsanitized HTML render')))
          ? `PR ${PR_SECURITY_NO}: sendBack missing reason or security finding` : '',
        !audit.some(a => a.pr === PR_SECURITY_NO && a.outcome === 'sent-back' && a.actor === 'CROWN') ? `PR ${PR_SECURITY_NO}: missing sent-back audit row` : '',
        !transport.edits.some(e => e.view.text.includes('❌ 반송됨')) ? 'Telegram card edit missing ❌ 반송됨' : '',
        // Head change invalidates open & tapped decisions
        !cardOpenVoid || !r2.voided.some(v => v.pr === PR_SECURITY_OPEN_VOID && v.why === 'head 바뀜 · 무효')
          ? `PR ${PR_SECURITY_OPEN_VOID}: open card not voided on head change` : '',
        !transport.edits.some(e => e.view.text.includes('head 바뀜 · 무효')) ? 'Telegram card edit missing head 바뀜 · 무효' : '',
        !cardTappedVoid || !r2.voided.some(v => v.pr === PR_SECURITY_TAPPED_VOID)
          ? `PR ${PR_SECURITY_TAPPED_VOID}: tapped YES not voided on head change` : '',
        openVoidWaivers.length !== 0 || tappedVoidWaivers.length !== 0 ? 'head-changed PR wrote a waiver row' : '',
        !audit.some(a => a.pr === PR_SECURITY_TAPPED_VOID && a.outcome === 'signature-void')
          ? `PR ${PR_SECURITY_TAPPED_VOID}: missing signature-void audit row` : '',
        // Card ref check
        !reviewWaiverRef(PR_SECURITY_YES, H1).startsWith('review-waiver-v1:') ? 'reviewWaiverRef malformed' : '',
      ].filter(Boolean);

      if (problems.length) return { ok: false, diff: problems.join(' · '), reason: problems[0]! };
      return { ok: true };
    },
  },
];
