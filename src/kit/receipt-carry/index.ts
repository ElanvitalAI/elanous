import { mainOverlap } from '../land-overlap/index.js';
import { Glob } from 'bun';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { proveReviewCarry } from '../../cli/review-carry.js';
import { gitAt } from '../../git-fs/smart-run.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { putReceiptRow, readReceiptRows } from '../receipt/index.js';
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
  kinds: Record<string, { paths: string[] | { from: string; key: string }; carry?: string; descendant_irrelevant?: boolean; rerun?: { limit: number; window_seconds: number } }>;
};
type Input = {
  repo: string; pr: number; oldHead: string; newHead: string; kind: string; policy?: Policy;
  check?: string; stateRoot?: string; waiverReason?: string; baseline?: boolean; recordedPatchId?: string;
};
type Evidence = {
  sameOwnChange: 'patch-id' | 'own-lines' | 'clean-merge' | 'irrelevant-descendant' | null;
  mainFiles: string[]; overlap: string[];
};
type Decision = { verdict: 'carry' | 'rerun' | 'suppressed'; why: string; evidence: Evidence };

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

const ownDiff = 'own change differs or unproven';
const suppressed = 'rerun-same-head-suppressed';
export const winCheck = 'win-real-machine';

function auditRow(root: string, pr: number, head: string, ref: string, odi: string, status: string, why: string, budget?: { limit: number; windowMs: number }) {
  const shape = loadReceiptLedgerShape();
  const audit = Object.freeze({ kind: 'carry', writer: 'receipt-carry', goal: null, pr, odi, head, ref, status, why });
  pendingAudits.add(audit);
  try { return putReceiptRow(receiptLedgerPath(root, shape), audit, shape, budget); }
  finally { pendingAudits.delete(audit); }
}

function rerunKey(pr: number, head: string, check: string) {
  return createHash('sha1').update(JSON.stringify(['win', pr, head, check])).digest('hex');
}

// Only a validated exact receipt can supply a machine verdict. Audit rows never grant admission.
export function recordWinReplay(root: string, pr: number, head: string, check: string, result: string) {
  const odi = rerunKey(pr, head, check);
  const rows = readReceiptRows(receiptLedgerPath(root));
  const request = rows.reverse().find(r => r?.kind === 'carry' && r.odi === odi && r.status === 'rerun');
  if (!request || rows.some(r => r?.odi === odi && r.status === suppressed)) return;
  auditRow(root, pr, head, String(request.ref), odi, suppressed, `${suppressed} · prior=${result} · ${request.why}`);
}

/** Audit rows never authorize a carry. */
export function carryReceipt(input: Input): Decision {
  const { repo, pr, kind, oldHead, newHead } = input;
  const waiverReason = typeof input.waiverReason === 'string' ? input.waiverReason : undefined;
  const evidence: Evidence = { sameOwnChange: null, mainFiles: [], overlap: [] };
  let patchId = '';
  let rerun: { limit: number; window_seconds: number } | undefined;
  function measure(): string | null {
    const policy: Policy = input.policy ?? parse(readFileSync(join(policies, 'receipt-carry.yaml'), 'utf8'));
    rerun = policy.kinds.win?.rerun;
    const patterns = pathsFor(policy, kind);
    const paths = patterns.map(pattern => new Glob(pattern));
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
    const impact = mainOverlap(git, oldHead, after.mergeBase, before.mergeBase, patterns);
    if (!impact) return 'main diff unmeasured';
    evidence.mainFiles = [...impact.mainFiles];
    evidence.overlap = impact.paths;
    if (impact.verdict !== 'disjoint') return 'main touches relevant paths';
    const a = identityAt(git, before.head, before.mergeBase, identity);
    const b = identityAt(git, after.head, after.mergeBase, identity);
    if (!a.ok || !b.ok || !a.files || !b.files) return 'own change unmeasured';
    if (input.recordedPatchId !== undefined && a.patchId !== input.recordedPatchId) return 'receipt patch mismatch';
    patchId = b.patchId;
    // A real-machine result measures the Windows tree. A descendant may add
    // unrelated PR files without invalidating that measurement, but never a
    // waiver, an unmeasured diff, or a change to a relevant path.
    const descendant = policy.kinds[kind]?.descendant_irrelevant === true &&
      input.recordedPatchId !== undefined && !('waiverReason' in input) &&
      git(['merge-base', '--is-ancestor', oldHead, newHead]).status === 0;
    if (descendant) {
      const delta = git(['diff', '--no-renames', '--name-only', '-z', oldHead, newHead]);
      if (delta.status !== 0 || (delta.stdout && !delta.stdout.endsWith('\0')) || delta.stdout.includes('\uFFFD')) return 'head diff unmeasured';
      if (delta.stdout.split('\0').filter(Boolean).some(file => paths.some(g => g.match(file)))) return ownDiff; // = an own change to a relevant path · keeps the per-head rerun suppression (#47932)
      evidence.sameOwnChange = 'irrelevant-descendant';
      return null;
    }
    const match = compareIdentity(a, b, identity);
    if (match.same) evidence.sameOwnChange = match.via === 'patch-id' ? 'patch-id' : 'own-lines';
    else {
      const proof = proveReviewCarry(repo, oldHead, newHead);
      // Exclude review.md-only proofs and bind the proof to the exact measured main range.
      if (!proof.ok || proof.oldBase !== before.mergeBase || proof.newBase !== after.mergeBase) return ownDiff;
      evidence.sameOwnChange = 'clean-merge';
    }
    return null;
  }
  let failure: string | null;
  try { failure = measure(); } catch { failure = 'policy or git unreadable'; }
  const verdict = failure ? 'rerun' : 'carry';
  const why = [kind, failure ?? evidence.sameOwnChange, waiverReason].filter(Boolean).join(' · ').replace(/[\r\n]+/g, ' ');
  try {
    const root = input.stateRoot ?? effectiveInstanceRoot();
    if (kind === 'win' && failure === ownDiff && rerun) {
      const positive = (n: number) => Math.max(1, Math.min(Number.MAX_SAFE_INTEGER, Math.trunc(n) || 1));
      const limit = positive(rerun.limit);
      const windowMs = positive(rerun.window_seconds) * 1000;
      const odi = rerunKey(pr, newHead, input.check ?? winCheck);
      const outcome = auditRow(root, pr, newHead, oldHead, odi, verdict, why, { limit, windowMs });
      if (outcome.twin) {
        const cause = `${suppressed} · prior=rerun · ${outcome.id} · ${why}`;
        auditRow(root, pr, newHead, oldHead, odi, suppressed, cause);
        return { verdict: 'suppressed', why: cause, evidence };
      }
    } else {
      // Other refusals still have a distinct audit per decision.
      auditRow(root, pr, newHead, oldHead, createHash('sha1').update(randomUUID()).digest('hex'), verdict, why);
    }
    if (verdict === 'carry') {
      const { appendLedger } = require('../../land-graph/land-graph.js') as typeof import('../../land-graph/land-graph.js');
      appendLedger(root, { at: new Date().toISOString(), mode: 'live', event: 'receipt.carried', pr, head: newHead,
        from_head: oldHead, to_head: newHead, kind, patch_id: patchId, via: evidence.sameOwnChange! });
    }
  } catch { return { verdict: 'rerun', why: 'carry audit unavailable', evidence }; }
  return { verdict, why, evidence };
}

/** The one re-gate of (PR ⊕ head) on the desk: none · open (queued/running) · done · failed (failed/lost/cancelled). */
export type RegateState = 'none' | 'open' | 'done' | 'failed';
export type MainCarry = { readonly verdict: 'carry' | 'rerun' | 'aside'; readonly why: string };

/**
 * SMART-RECEIPT-COMMON — a GREEN same-head receipt after main moved past its base (TRAIN-REGATE-SPENT-CARRY · 대표 12-21 13:2x
 * «재검사는 스마트 영수증 활약 범위»). The ONE decision; the train, the desk and rehome follow its verdict:
 *   carry = main disjoint · touching · unmeasured (the train's combined check on current main is the proof) · or the head's one
 *           re-gate already done (its receipt is the newest; no second re-gate of the same head)
 *   rerun = main overlapping (shared paths or type roots) and the head was never re-gated — ONE cheap re-gate (pregate-light)
 *   aside = overlapping and the one re-gate failed (desk retries spent) — the repair lane, never the desk again
 * S: 12-21 13:10 KST 212 «re-gate … already done (desk retries spent)» rows in 30 min (5 heads × 20 · train landed 1/30 min):
 *    #48918 re-gated every non-disjoint impact and asked the desk again each pick for a head it had already re-gated.
 */
export function carryAcrossMain(impact: string | undefined, regate: () => RegateState): MainCarry {
  if (impact !== 'overlapping') return { verdict: 'carry', why: `main ${impact ?? 'unmeasured'} since pregate · carried (train check on current main)` };
  const state = regate();
  if (state === 'done') return { verdict: 'carry', why: 'main overlapping since pregate · re-gate already done · carried' };
  if (state === 'failed') return { verdict: 'aside', why: 'main overlapping since pregate · re-gate failed (desk retries spent) · repair lane' };
  return { verdict: 'rerun', why: 'Main impact since pregate' };
}
