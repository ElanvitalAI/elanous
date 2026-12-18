import { Glob } from 'bun';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { proveReviewCarry } from '../../cli/review-carry.js';
import { gitAt } from '../../git-fs/smart-run.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { putReceiptRow } from '../receipt/index.js';
import { loadReceiptLedgerShape, receiptLedgerPath } from '../receipt/ledger-policy.js';
import { compareIdentity, identityAt, loadReceiptIdentityPolicy, ownBase } from '../receipt-identity/index.js';
import { SHA40 } from '../smart-merge/delta.js';

// A serialized audit (including its writer label) cannot grant write access.
const pendingAudits = new WeakSet<object>();
export function isPendingCarryAudit(row: object): boolean {
  return pendingAudits.has(row);
}

const policies = resolve(import.meta.dir, '../../../graphs/policies');
type Policy = {
  kinds: Record<string, { paths: string[] | { from: string; key: string }; carry?: string }>;
};
type Input = {
  repo: string; pr: number; oldHead: string; newHead: string; kind: string; policy?: Policy;
  stateRoot?: string; waiverReason?: string; baseline?: boolean; recordedPatchId?: string;
};
type Evidence = {
  sameOwnChange: 'patch-id' | 'own-lines' | 'clean-merge' | null;
  mainFiles: string[]; overlap: string[];
};
type Decision = { verdict: 'carry' | 'rerun'; why: string; evidence: Evidence };

function strings(value: unknown): string[] {
  if (!Array.isArray(value) || !value.length || !value.every(s => typeof s === 'string' && s.trim() === s && s)) {
    throw Error('invalid policy list');
  }
  return value;
}

function pathsFor(policy: Policy, kind: string) {
  const entry = Object.hasOwn(policy.kinds, kind) && policy.kinds[kind];
  if (!entry || (entry.carry !== undefined && entry.carry !== 'receipt-carry')) throw Error('unknown policy');
  const { paths } = entry;
  if (Array.isArray(paths)) return strings(paths);
  if (!/^[\w-]+\.yaml$/.test(paths.from)) throw Error('invalid reference');
  const source = parse(readFileSync(join(policies, paths.from), 'utf8'));
  return strings(source[paths.key]);
}

export function runnerBaseline(root: string, pr: number, head: string, base: string): boolean {
  const { matchesRunnerBaseline } = require('../../land-graph/win-receipt-runner.js') as typeof import('../../land-graph/win-receipt-runner.js');
  return matchesRunnerBaseline(root, pr, head, base);
}

/**
 * A waiver reason that may deny the baseline → the carry is withheld (fail closed · the result is only a re-run).
 * #46942 r1f→r1h (목자20 방향): widen in ONE direction instead of chasing phrasings — a reason that mentions «baseline» / «기준선» /
 * «베이스라인» ANYWHERE and carries any negation ANYWHERE (not · no · n't · never · none · non- · nor · 아니·아닙 · 않 · 없 · 비-) denies.
 * Whole reason, no clause split: punctuation can't separate the negation from the mention («기준선, 아님» · «baseline. not»).
 * INTENDED over-refusal: «baseline failure was not caused by this PR» · «not flaky: baseline on main» affirm the baseline yet are refused
 * → re-run. Safe because the reason never grants: authority = baseline === true ⊕ the runner's own baseline row.
 */
export function deniesBaseline(reason: string): boolean {
  const r = reason.normalize('NFKC').toLowerCase().replace(/[\u2018\u2019\u02bc`]/gu, "'");
  if (/\bbaseline\b\s*[:=]\s*(?:no|false|none|n)\b/u.test(r)) return true; // «baseline: n» — «n» alone is not a negation word
  const mentions = /baseline|기준선|베이스라인/u;
  const negation = /\b(?:not|no|non|never|none|nor|neither|nothing)\b|n't\b|\b(?:isnt|arent|wasnt|werent|doesnt|dont|didnt|hasnt|hadnt|cant|wont|shouldnt)\b|\bnon-|아니|아님|아닌|아닙|아냐|아녜|않|없|(?:^|[\s(])(?:비|非)\s*(?:기준선|베이스라인)/u;
  return mentions.test(r) && negation.test(r);
}

/** Audit rows never authorize a carry. */
export function carryReceipt(input: Input): Decision {
  const { repo, pr, kind, oldHead, newHead } = input;
  const waiverReason = typeof input.waiverReason === 'string' ? input.waiverReason : undefined;
  const evidence: Evidence = { sameOwnChange: null, mainFiles: [], overlap: [] };
  let patchId = '';
  function measure(): string | null {
    const policy: Policy = input.policy ?? parse(readFileSync(join(policies, 'receipt-carry.yaml'), 'utf8'));
    const paths = pathsFor(policy, kind).map(pattern => new Glob(pattern));
    // Waiver reason is display-only (must be readable text), never a verdict input: authority = baseline === true ⊕ runner baseline row.
    if ('waiverReason' in input || 'baseline' in input) {
      if (!waiverReason?.trim()) return 'unreadable waiver reason';
      if (input.baseline !== true || kind !== 'win') return 'non-baseline waiver';
      // #46942 r1 must: a reason that denies the baseline («not a baseline issue» · «기준선 아님») contradicts the key — the carry is
      // refused (fail closed). The reason never GRANTS a carry; it can only withhold one.
      if (deniesBaseline(waiverReason)) return 'waiver reason denies baseline';
    }
    if (!SHA40.test(oldHead) || !SHA40.test(newHead) || oldHead === newHead) return 'invalid heads';
    const git = gitAt(repo);
    const identity = loadReceiptIdentityPolicy();
    const before = ownBase(git, oldHead, identity);
    const after = ownBase(git, newHead, identity);
    if (!before.ok || !after.ok || before.main !== after.main) return 'main or head unmeasured';
    if (input.baseline && !runnerBaseline(input.stateRoot ?? effectiveInstanceRoot(), pr, oldHead, before.mergeBase)) {
      return 'no matching runner baseline for PR failures';
    }
    const diff = git(['diff', '--no-renames', '--name-only', '-z', before.mergeBase, after.mergeBase]);
    if (diff.status !== 0 || (diff.stdout && !diff.stdout.endsWith('\0')) || diff.stdout.includes('\uFFFD')) return 'main diff unmeasured';
    evidence.mainFiles = diff.stdout.split('\0').filter(Boolean);
    evidence.overlap = evidence.mainFiles.filter(file => paths.some(g => g.match(file)));
    if (evidence.overlap.length) return 'main touches relevant paths';
    const a = identityAt(git, before.head, before.mergeBase, identity);
    const b = identityAt(git, after.head, after.mergeBase, identity);
    if (!a.ok || !b.ok || !a.files || !b.files) return 'own change unmeasured';
    if (input.recordedPatchId !== undefined && a.patchId !== input.recordedPatchId) return 'receipt patch mismatch';
    patchId = b.patchId;
    const match = compareIdentity(a, b, identity);
    if (match.same) evidence.sameOwnChange = match.via === 'patch-id' ? 'patch-id' : 'own-lines';
    else {
      const proof = proveReviewCarry(repo, oldHead, newHead);
      // Exclude review.md-only proofs and bind the proof to the exact measured main range.
      if (!proof.ok || proof.oldBase !== before.mergeBase || proof.newBase !== after.mergeBase) return 'own change differs or unproven';
      evidence.sameOwnChange = 'clean-merge';
    }
    return null;
  }
  let failure: string | null;
  try { failure = measure(); } catch { failure = 'policy or git unreadable'; }
  const verdict = failure ? 'rerun' : 'carry';
  const why = [kind, failure ?? evidence.sameOwnChange, waiverReason].filter(Boolean).join(' · ').replace(/[\r\n]+/g, ' ');
  try {
    const shape = loadReceiptLedgerShape();
    const root = input.stateRoot ?? effectiveInstanceRoot();
    // putReceiptRow de-duplicates by ODI/status. An audit event must survive repeated decisions on the same heads.
    const odi = createHash('sha1').update(randomUUID()).digest('hex');
    const audit = Object.freeze({ kind: 'carry', writer: 'receipt-carry', goal: null, pr, odi, head: newHead, ref: oldHead, status: verdict, why });
    pendingAudits.add(audit);
    try { putReceiptRow(receiptLedgerPath(root, shape), audit, shape); }
    finally { pendingAudits.delete(audit); }
    if (verdict === 'carry') {
      const { appendLedger } = require('../../land-graph/land-graph.js') as typeof import('../../land-graph/land-graph.js');
      appendLedger(root, { at: new Date().toISOString(), mode: 'live', event: 'receipt.carried', pr, head: newHead,
        from_head: oldHead, to_head: newHead, kind, patch_id: patchId, via: evidence.sameOwnChange! });
    }
  } catch { return { verdict: 'rerun', why: 'carry audit unavailable', evidence }; }
  return { verdict, why, evidence };
}
