import { readReviewProof } from '../../kit/review-loop/proof.js';
import { classifyFinding, loadReviewTriagePolicy } from '../review-finding-triage.js';
import { OP_CORE_DISPOSITIONS, type OpCoreDisposition } from '../op-core-waiver.js';

export class ReviewRefusal extends Error {
  constructor(reason: string, readonly core: string[]) { super(reason); }
}

// Dispositions describe rejected edges only. They never grant a waiver or downgrade an explicit core.
export function reviewSplit(row: Record<string, unknown>) {
  const policy = loadReviewTriagePolicy();
  const proof = readReviewProof(row);
  const core: string[] = [];
  const rejected: { text: string; disposition: OpCoreDisposition; rule: string }[] = [];
  const classified = !proof.invalidFindings && proof.findings?.length ? proof.findings : undefined;
  const legacy = Array.isArray(row.mustFix) ? row.mustFix : [];
  for (const f of classified ?? legacy) {
    if (f?.fixed === true) continue;
    const text = typeof f === 'string' ? f : f?.text ?? f?.title ?? JSON.stringify(f);
    if (typeof text !== 'string' || !text.trim()) continue;
    const { cls, rule } = classifyFinding(text, policy);
    if (f?.class === 'core' || rule === 'unparsed' || (f?.class !== 'edge' && policy.blocking.includes(cls))) {
      core.push(text);
      continue;
    }
    const disposition = OP_CORE_DISPOSITIONS.find(d => d === f?.disposition || text.startsWith('[' + d + ']')) ??
      (policy.carryOver.markers.some(m => m.test(text)) ? 'carried-over'
        : cls === 'scope-split' ? 'op-decision-split' : cls === 'proof-request' ? 'reviewer-context-truncated'
        : cls === 'security-post' ? 'security-post-fu' : 'reviewer-error');
    rejected.push({ text, disposition, rule });
  }
  return { core, rejected };
}
