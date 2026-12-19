import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readPrReviewRows } from '../review-loop/r1-eval.js';
import { judgeOpCoreWaiver, readOpCoreWaiver } from '../../land-graph/op-core-waiver.js';
import { legacyReviewSecurityCount, openCore, readReviewProof } from '../review-loop/proof.js';
import { loadReviewRoundsPolicy } from '../review-rounds/index.js';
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
  // FAIL holds even at zero. Only a complete disposition of the classified row releases it.
  const stamp = core?.length && readOpCoreWaiver(root, pr, latest.head);
  if (stamp && core) {
    const { loadReviewHoldPolicy, savedReviewCountUnknown } = require('../../land-graph/review-hold.js') as typeof import('../../land-graph/review-hold.js');
    let policy;
    try { policy = loadReviewHoldPolicy(); } catch { /* keep the hold if the grant cannot be read */ }
    if (policy?.opCoreScope && policy.failVerdicts.includes(verdict.toLowerCase()) &&
      judgeOpCoreWaiver(stamp, { pr, head: latest.head, policy: policy.opCoreScope, fails: [{
        head: latest.head, at: latest.at, count: must, musts: core.map(f => f.text),
        security: legacyReviewSecurityCount(row), unknown: savedReviewCountUnknown(row, policy),
      }] }).ok) return null;
  }
  const rounds = row.reviewRounds as { owner?: unknown; round?: unknown } | undefined;
  const owner = rounds?.owner;
  const to = typeof owner === 'string' && owner.trim() ? owner.trim() : notify.fallbackTo;
  // A reviewer can overwrite the same head's result file. Scope delivery to this review and recipient.
  const delivery = createHash('sha256').update(JSON.stringify([
    latest.file, latest.at, rounds?.round, verdict, to,
  ])).digest('hex');
  return { pr, head, verdict, must, from: notify.from,
    to, delivery,
    reason: `review-must-open: PR #${pr} head ${head} review ${verdict} must ${must}` };
}

/** Under the launch lock, before either a queue mutation or an answer from a cached receipt.
 * Refusals never manufacture a Job. Retry a failed handoff, but never mail once per resubmit. */
export function enforceReviewHold(store: DeskStore, input: {
  kind: string; by: string; params: Readonly<Record<string, string>>;
}, key: string): void {
  if (input.kind !== 'pregate-light') return;
  const root = dirname(store.root);
  const hold = reviewMustOpen(Number(input.params.pr), input.params.head!, root);
  if (!hold) return;
  const dir = join(store.root, 'review-must-open');
  const sent = join(dir, `${key}-${hold.delivery}`);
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
