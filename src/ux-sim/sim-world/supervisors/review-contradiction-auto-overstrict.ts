import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadInterRoundPolicy, readSavedRounds, triageRound } from '../../../kit/review-loop/inter-round.js';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import { loadReviewHoldPolicy, readReviewWaivers, reviewAdmission } from '../../../land-graph/review-hold.js';
import { loadReviewWaiverPolicy, runReviewWaiver, type ReviewWaiverPorts } from '../../../land-graph/review-waiver.js';
import type { SimWorldScenario } from '../types.js';

export async function runContradictionTick(options: { otherPr?: boolean; security?: boolean; unauthorized?: boolean; commentFails?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'contradiction-waiver-'));
  try {
    const pr = 45172; const head = 'b'.repeat(40); const old = 'a'.repeat(40);
    const now = new Date('2026-12-11T00:03:00Z'); const failAt = '2026-12-11T00:02:00Z';
    const finding = 'Delete `config.key` from the configuration';
    const dir = join(root, 'review-results'); mkdirSync(dir);
    for (const row of [{ head: old, at: '2026-12-11T00:01:00Z', text: 'Keep `config.key` in the configuration' }, { head, at: failAt, text: finding }])
      writeFileSync(join(dir, `pr-${options.otherPr && row.head === old ? 45141 : pr}-${row.head.slice(0, 12)}.json`), JSON.stringify({ pr: options.otherPr && row.head === old ? 45141 : pr, reviewed: true, headCommit: row.head, at: row.at, verdict: 'fail', mustFix: [row.text], respondedModel: 'sim-reviewer' }));
    const hold = loadReviewHoldPolicy(); const policy = loadReviewWaiverPolicy();
    const item: PrInfo = { number: pr, head, base: 'main', draft: false, state: 'OPEN', title: 'config correction', author: 'sim-author', files: ['config.ts'] };
    const comments: Array<{ at: string; author: string; text: string; url: string }> = [];
    const events: Record<string, unknown>[] = [];
    const ledger = new DecisionLedger({ stateDir: join(root, 'decisions'), now: () => now, resolveVersion: () => ({ released: '0.4.11', dev: '0.4.12' }) as never });
    const ports: ReviewWaiverPorts = {
      now: () => now, stateRoot: root, listPrs: async () => [item],
      admission: p => reviewAdmission({ pr: p.number, head: p.head, title: p.title, labels: [], files: p.files, landHold: null,
        // REVIEW-UNKNOWN-COUNT-FAIL-CLOSED: the FAIL carries its finding as an open core (a FAIL with no countable finding is re-read first)
        pregateSecurity: { status: 'REVIEW_REQUIRED', candidates: 2 }, reviews: [{ head, verdict: 'FAIL', reviewer: 'sim-reviewer', at: failAt, must: 1, proof: { findings: [{ text: finding, class: 'core' }] } }],
        waivers: readReviewWaivers(root, hold, p.number), carries: () => ({ same: false, unmeasured: false, reason: 'different' }) }, hold),
      pregate: () => ({ status: 'LIGHT_PASS_NOT_FULL_GATE', head, carried: false }),
      review: () => ({ securityFindings: options.security ? ['auth bypass'] : [], mustFix: [finding], reviewer: 'sim-reviewer', failAt }),
      securityPathContact: () => false,
      comments: async () => comments,
      comment: async (_n, text) => { if (options.commentFails) return false; comments.push({ at: now.toISOString(), author: options.unauthorized ? 'sim-untrusted' : policy.rationaleAuthors[0]!, text, url: 'https://example.test/comment' }); return true; },
      prState: async () => 'OPEN', prNow: async () => item, prUrl: () => null, diffStats: () => null,
      ledger, cardMessage: () => null, cardStatus: () => {}, crownIds: () => [],
      sendBack: async () => ({ mailed: false, commented: false }), digest: async () => true,
      reviewHoldPolicy: () => hold, callLLM: null, event: row => { events.push(row); },
    };
    const out = await runReviewWaiver(ports, policy, { root: join(root, 'graph-state') });
    return { waived: out.waived.length, comment: comments[0]?.text ?? '', ledger: readReviewWaivers(root, hold, pr).length, events, detail: JSON.stringify(out) };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

// PR identity is the #45172 config-key example in the goal; rows have the real review-results shape.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-CONTRADICTION-AUTO-OVERSTRICT',
  title: 'Contradictory review rounds delegate; security and unrelated findings remain binding',
  async run() {
    const root = mkdtempSync(join(tmpdir(), 'sim-review-contradiction-'));
    try {
      const dir = join(root, 'review-results');
      mkdirSync(dir);
      const pr = 45172;
      const rows = [
        { head: 'first', at: '2026-12-11T00:00:00Z', mustFix: ['Keep `config.key` in the configuration'] },
        { head: 'middle', at: '2026-12-11T00:01:00Z', mustFix: ['Fix the unrelated rendering defect'] },
        { head: 'last', at: '2026-12-11T00:02:00Z', mustFix: ['Delete `config.key` from the configuration'] },
      ];
      for (const row of rows) writeFileSync(join(dir, `pr-${pr}-${row.head}.json`), JSON.stringify({ pr, reviewed: true, headCommit: row.head, at: row.at, verdict: 'fail', respondedModel: 'sim-reviewer', mustFix: row.mustFix }));
      const saved = readSavedRounds(pr, root);
      const result = triageRound({ pr, ...saved }, loadInterRoundPolicy(), new Date('2026-12-11T00:03:00Z'));
      if (result?.verdict !== 'delegate' || result.findings[0]?.class !== 'over-strict' || !result.why.includes('r1 #1') || !result.why.includes('r3 #1'))
        return { ok: false, reason: 'contradiction-not-delegated', diff: JSON.stringify(result) };
      const security = triageRound({ pr, rounds: [...saved.rounds.slice(0, -1), { ...saved.rounds.at(-1)!, mustFix: ['Delete `config.key` from the configuration; auth bypass'] }] }, loadInterRoundPolicy(), new Date('2026-12-11T00:03:00Z'));
      if (security?.verdict !== 'security-only') return { ok: false, reason: 'security-not-preserved', diff: JSON.stringify(security) };
      const tick = await runContradictionTick();
      if (tick.waived !== 1 || tick.ledger !== 1 || !tick.comment.includes('r1 #1') || !tick.events.some(e => e.event === 'review-waiver.contradiction' && e.status === 'rationale-accepted')) return { ok: false, reason: 'waiver-tick-not-delegated', diff: tick.detail };
      for (const options of [{ otherPr: true }, { security: true }, { unauthorized: true }, { commentFails: true }]) {
        const outside = await runContradictionTick(options);
        if (outside.waived !== 0 || outside.ledger !== 0) return { ok: false, reason: 'unsafe-waiver', diff: JSON.stringify({ options, outside }) };
      }
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
