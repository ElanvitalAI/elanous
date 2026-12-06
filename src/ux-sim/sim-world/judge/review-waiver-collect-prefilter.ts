// REVIEW-WAIVER-COLLECT-PREFILTER (12-06 · 대표 «리뷰 면제 틱은 중요 장치») — the real review-waiver graph over a land universe shaped
// like the HQ on 12-06: many open PRs, few with a FAIL. The admission is the real review-hold admission; its receipt identity is a
// counted fake (live = several git calls per head). Expected: only FAIL PRs are measured · the FAIL with a rationale is auto-waived ·
// the FAIL without one goes back to its owner (no 대표 card) · a head that moves mid-run gets no waiver · a run stuck behind the lock
// names its holder and age in the tick line. No shadow mode.
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import { parseReviewHoldPolicy, readReviewWaivers, reviewAdmission } from '../../../land-graph/review-hold.js';
import { parseReviewWaiverPolicy, readAudit, reviewWaiverLine, runReviewWaiver, type ReviewWaiverPorts } from '../../../land-graph/review-waiver.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import type { SimWorldScenario } from '../types.js';

// The delegation lives 30 days past the scene clock (computed, never a literal date).
export const policyText = (expiresAt: string) => `
version: 1
delegations:
  - id: sim-over-strict
    granted_by: CROWN
    granted_at: '2026-12-05T11:43:00+09:00'
    directive: 'sim directive'
    approval: 'sim approval'
    expires_at: '${expiresAt}'
    scope: { functional_must_fix: true, security4_path_contact: true }
require:
  pregate_status: [GREEN, LIGHT_PASS_NOT_FULL_GATE]
  pregate_carried_ok: true
  rationale_markers: ['[review-over-strict]']
  rationale_after_review: true
  rationale_grace_min: 30
  rationale_min_chars: 12
  rationale_authors: [claude-op]
  auto_rationale: { enabled: false, after_min: 30, marker: '[review-waiver:auto-rationale]' }
ai: { brain: brain-base, timeout_ms: 2000, reason_chars: 240 }
classes: { over-strict: Overly strict }
unclassified_label: Unclassified
crown_escalation_classes: [security]
card:
  raised_by: TRAIN-MANAGER
  tier: first_class
  void_on_head_change: true
  void_reason: 'head changed'
  crown_via: [telegram]
  yes_reasons: ['over-strict']
  no_reasons: ['real defect']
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
export const HOLD_TEXT = `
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
const H = (c: string) => c.repeat(40);
const FAIL_AT = '2026-12-06T00:14:00Z';
const NOW = new Date('2026-12-06T01:20:00Z');
const OPEN_PRS = 150;
const WAIVE = 61001, REPAIR = 61002, MOVES = 61003;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-WAIVER-COLLECT-PREFILTER',
  title: 'Review waiver measures only FAIL PRs · rationale → auto-waive · none → owner repair · moved head → no waiver · stuck lock is named',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'review-waiver-prefilter');
    const text = policyText(new Date(NOW.getTime() + 30 * 86_400_000).toISOString());
    const policy = parseReviewWaiverPolicy(text);
    const hold = parseReviewHoldPolicy(HOLD_TEXT, { delegationsText: text });
    // The route is input to the review reader, not an expected result.
    const reviewer = resourceFacts().review.primary;
    const ledger = new DecisionLedger({ stateDir: join(root, 'decisions'), now: () => NOW, resolveVersion: () => ({ released: '0.4.6', dev: '0.4.7-dev.0' }) as never });
    const pr = (n: number, head = H('a')): PrInfo => ({ number: n, head, base: 'main', draft: false, state: 'OPEN', title: `sim ${n}`, author: 'SIM', files: ['src/sim/x.ts'] });
    const prs = [pr(WAIVE), pr(REPAIR), pr(MOVES), ...Array.from({ length: OPEN_PRS - 3 }, (_, i) => pr(62000 + i))];
    const failing = new Set([WAIVE, REPAIR, MOVES]);
    let identityCalls = 0;
    const measured = new Set<number>();
    const ports: ReviewWaiverPorts = {
      now: () => NOW, stateRoot: root,
      listPrs: async () => prs,
      hasFail: (n) => failing.has(n),
      admission: (p) => {
        measured.add(p.number);
        return reviewAdmission({
          pr: p.number, head: p.head, title: p.title, labels: [], files: p.files, landHold: null, pregateSecurity: { status: 'REVIEW_REQUIRED', candidates: 1 },
          reviews: failing.has(p.number) ? [{ head: p.head, verdict: 'FAIL', reviewer, at: FAIL_AT }] : [],
          waivers: readReviewWaivers(root, hold, p.number),
          carries: () => { identityCalls++; return { same: false, unmeasured: false, reason: 'PR-own diff changed' }; },
        }, hold);
      },
      pregate: (p) => ({ status: 'LIGHT_PASS_NOT_FULL_GATE', head: p.head, carried: false }),
      review: () => ({ securityFindings: [], mustFix: ['Missing edge-case test'], reviewer, failAt: FAIL_AT }),
      securityPathContact: () => false,
      comments: async (n) => (n === REPAIR ? [] : [{ at: '2026-12-06T00:45:00Z', author: 'claude-op', url: `https://example.test/pull/${n}#c`, text: '[review-over-strict] edge-case test only, no runtime path changes' }]),
      comment: async () => true,
      prState: async () => 'OPEN',
      prNow: async (n) => (n === MOVES ? pr(MOVES, H('b')) : prs.find(p => p.number === n) ?? null),
      prUrl: (n) => `https://example.test/pull/${n}`,
      diffStats: () => '1 file changed',
      ledger,
      cardMessage: () => null, cardStatus: () => {}, crownIds: () => ['1'],
      sendBack: async () => ({ mailed: true, commented: true }),
      digest: async () => true,
      reviewHoldPolicy: () => hold,
      callLLM: null,
    };
    const r = await runReviewWaiver(ports, policy, { root: join(root, 'graph-state') });
    const audit = readAudit(root, policy);
    ctx.recorder.event('review-waiver-prefilter:run', { status: r.status, measured: [...measured], identityCalls, waived: r.waived, repair: r.repair, timing: r.timing, audit: audit.map(a => [a.pr, a.outcome]) });

    // A second tick while a live holder has held the lock for 20 minutes: skipped, and the line names the holder and its age.
    const lock = join(root, dirname(policy.statePath), 'review-waiver.lock');
    mkdirSync(dirname(lock), { recursive: true });
    writeFileSync(lock, `${process.pid}\n`);
    const ago = new Date(Date.now() - 20 * 60_000);
    utimesSync(lock, ago, ago);
    const locked = await runReviewWaiver({ ...ports, now: () => new Date() }, policy, { root: join(root, 'graph-state-2') });
    const line = reviewWaiverLine(locked);
    ctx.recorder.event('review-waiver-prefilter:locked', { status: locked.status, line });

    const problems = [
      [...measured].sort().join(',') !== [...failing].sort().join(',') ? `measured ${measured.size} PRs (want only the ${failing.size} with a FAIL)` : '',
      r.waived.map(w => w.pr).join(',') !== String(WAIVE) ? `auto-waived ${r.waived.map(w => w.pr).join(',') || 'none'} (want ${WAIVE})` : '',
      !r.repair.some(x => x.pr === REPAIR) ? `${REPAIR} (no rationale) not returned to its owner` : '',
      ledger.list({ status: 'all' }).length !== 0 ? 'a 👑 card was raised for a non-security FAIL' : '',
      readReviewWaivers(root, hold, MOVES).length !== 0 || !audit.some(a => a.pr === MOVES && a.outcome === 'auto-waive-skipped') ? `${MOVES} (head moved) was waived or not audited` : '',
      locked.status !== 'locked' || !line.includes(`pid ${process.pid} · 20m`) ? `stuck lock not named: ${line || '(empty line)'}` : '',
    ].filter(Boolean);
    if (problems.length) return { ok: false, diff: problems.join(' · '), reason: problems[0]! };
    return { ok: true };
  },
}];
