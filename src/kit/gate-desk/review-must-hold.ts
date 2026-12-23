import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readPrReviewRows } from '../review-loop/r1-eval.js';
import { judgeOpCoreWaiver, readOpCoreWaiver } from '../../land-graph/op-core-waiver.js';
import { legacyReviewSecurityCount, openCore, readReviewProof } from '../review-loop/proof.js';
import { loadReviewRoundsPolicy } from '../review-rounds/index.js';
import { REHOME_BY } from '../../land-graph/receipt-rehome.js';
import { ReviewRefusal, reviewSplit } from '../../land-graph/train/review-split.js';
import type { DeskStore } from './index.js';

/** Use the review door's chronology across reviewers, including its scoped/waiver exclusions. */
export function reviewMustOpen(pr: number, head: string, root: string) {
  const latest = readPrReviewRows(pr, root).filter(r => r.row.invalid !== true).at(-1);
  if (!latest || latest.head !== head.toLowerCase()) return null;
  const { row } = latest;
  const verdict = String(row.verdict).trim().toUpperCase();
  const proof = readReviewProof(row);
  const core = proof.findings && !proof.invalidFindings ? openCore(proof) : undefined;
  const must = core ? core.length
    : Array.isArray(row.mustFix) ? row.mustFix.filter(f => typeof f === 'string' ? f.trim()
      : f && typeof f === 'object' && !f.disposition && !f.fixed).length : 0;
  const { pregateHold, notify } = loadReviewRoundsPolicy();
  if (!pregateHold.always.includes(verdict) && !(must > 0 && pregateHold.withOpenMust.includes(verdict))) return null;
  // FAIL holds even at zero. Release only when the stamp covers every classified FAIL on this head.
  const stamp = core?.length && readOpCoreWaiver(root, pr, latest.head);
  if (stamp && core) {
    const { createReviewIndex, loadReviewHoldPolicy, opCoreFailOf, findingsUnreadable } = require('../../land-graph/review-hold.js') as typeof import('../../land-graph/review-hold.js');
    const policy = (() => { try { return loadReviewHoldPolicy(); } catch { return null; } })();
    if (policy?.opCoreScope && policy.failVerdicts.includes(verdict.toLowerCase())) {
      // The round reader excludes scoped files. Land indexes their FAILs beside the full review.
      const reviews = createReviewIndex(root, () => true, () => policy.legacyPairMin, () => policy.failVerdicts)(pr);
      const fails = reviews.filter(r => r.head === latest.head && policy.failVerdicts.includes(r.verdict.toLowerCase()))
        .map(r => opCoreFailOf(r, policy));
      // Keep the triggering round even for legacy filenames outside the index. The judge deduplicates texts.
      fails.push(opCoreFailOf({ head: latest.head, at: latest.at, verdict, reviewer: String(row.model ?? '?'),
        proof, must, security: legacyReviewSecurityCount(row), ...(findingsUnreadable(row) ? { unknownCount: true } : {}) }, policy));
      if (judgeOpCoreWaiver(stamp, { pr, head: latest.head, policy: policy.opCoreScope, fails }).ok) return null;
    }
  }
  const rounds = row.reviewRounds as { owner?: unknown; round?: unknown } | undefined;
  const owner = rounds?.owner;
  const writer = typeof owner === 'string' && owner.trim() ? owner.trim() : notify.fallbackTo;
  // Only a hand reads a mail about its own PR and works on it. Every other name got 479 of these in one day and none became a repair.
  const repair = notify.repairTo && !writer.startsWith('HAND-') ? notify.repairTo : null;
  const to = repair ?? writer;
  // A reviewer can overwrite the same head's result file. Scope delivery to this review and recipient.
  const delivery = repair ? `${to}-${new Date().toISOString().slice(0, 10)}` : createHash('sha256').update(JSON.stringify([
    latest.file, latest.at, rounds?.round, verdict, to,
  ])).digest('hex');
  return { row, pr, head, verdict, must, from: notify.from, day: repair !== null,
    to, delivery,
    reason: `review-must-open: PR #${pr} head ${head} review ${verdict} must ${must}` };
}

/** Under the launch lock, before either a queue mutation or an answer from a cached receipt.
 * Refusals never manufacture a Job. Retry a failed handoff, but never mail once per resubmit. */
export function enforceReviewHold(store: DeskStore, input: {
  kind: string; by: string; params: Readonly<Record<string, string>>;
}, key: string): void {
  if (input.kind !== 'pregate-light') return;
  // A landed PR's receipt measures its tests; whether its review is clear is asked where the cell is signed (LANDED-RECEIPT-NO-REVIEW-HOLD).
  if (input.params.merged === 'true') return;
  const root = dirname(store.root);
  const review = reviewMustOpen(Number(input.params.pr), input.params.head!, root);
  if (!review) return;
  const { row, ...hold } = review;
  if (input.by === REHOME_BY && input.params.train === 'regate') {
    const { core, rejected } = reviewSplit(row);
    if (rejected.length) store.event({ ev: 'review-edge-rejected', key, pr: hold.pr, head: hold.head, rejected });
    // Only the measurement can proceed. The independent review admission at merge still applies.
    if (!core.length && rejected.length && row.findingsUnparsed !== true && Array.isArray(row.mustFix)
      && legacyReviewSecurityCount(row) === 0 && !readReviewProof(row).invalidFindings) return;
    // TRAIN-REVIEW-FAIL-OUT-TO-REPAIR: an open review on a train re-gate is the PR's own failure — judged once, handed to repair.
    // Never the plain refusal below: that one returns `error` to the rehome and the next pick re-submits (≈12 retries per pick).
    store.event({ ev: 'review-must-open', key, by: input.by, ...hold, handoff: 'train-repair' });
    throw new ReviewRefusal(hold.reason, core.length ? core : [hold.reason]);
  }
  const dir = join(store.root, 'review-must-open');
  const sent = join(dir, `${hold.day ? `pr-${hold.pr}` : key}-${hold.delivery}`);
  let handoff = 'already-sent';
  if (!existsSync(sent)) {
    try {
      const { openMsgStore, defaultMsgStorePath } = require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js');
      const mail = openMsgStore(defaultMsgStorePath(root));
      try {
        const posted = mail.post({ from: hold.from, to: hold.to, kind: 'request', intent: 'request', needsAck: true,
          correlationId: key, body: `${hold.reason} → review-rounds: resolve the open findings and push a new head before pregate.` });
        mkdirSync(dir, { recursive: true });
        writeFileSync(sent, String(posted.id));
        handoff = 'sent';
      } finally { mail.close(); }
    } catch (error) { handoff = `retry: ${String(error)}`; }
  }
  store.event({ ev: 'review-must-open', key, by: input.by, ...hold, handoff });
  throw new Error(hold.reason);
}
