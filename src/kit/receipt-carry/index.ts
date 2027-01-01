import { landOverlap, mainOverlap } from '../land-overlap/index.js';
import { Glob } from 'bun';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { proveReviewCarry } from '../../cli/review-carry.js';
import { gitAt } from '../../git-fs/smart-run.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { opsNumber } from '../ops-values/reader.js';
import { putReceiptRow, readReceiptRows } from '../receipt/index.js';
import { loadReceiptLedgerShape, receiptLedgerPath } from '../receipt/ledger-policy.js';
import { compareIdentity, identityAt, loadReceiptIdentityPolicy, ownBase, type OwnIdentity, type ReceiptIdentityPolicy } from '../receipt-identity/index.js';
import { guardedRepairBetween } from '../receipt-identity/guarded-mark.js';
import { SHA40 } from '../smart-merge/delta.js';
import type { AcrossMain } from './across-main.js';
import { isCode, mergedTree, ownLines, reachOf } from './reads.js';
import { gateStandsWhy, greenMainsInARow } from './steady-green.js';
import { DEFAULT_CORE_PATHS } from '../../agent-mission/review-depth.js';

// A serialized audit (including its writer label) cannot grant write access.
const pendingAudits = new WeakSet<object>();
export function isPendingCarryAudit(row: object): boolean {
  return pendingAudits.has(row);
}

const policies = resolve(import.meta.dir, '../../../graphs/policies');
type Policy = {
  kinds: Record<string, { paths: 'pr-own' | string[] | { from: string; key: string }; also?: string[]; max_behind?: { from: string; key: string }; steady_greens?: number; carry?: string; descendant_irrelevant?: boolean; rerun?: { limit: number; window_seconds: number } }>;
};
type Input = {
  repo: string; pr: number; oldHead: string; newHead: string; kind: string; policy?: Policy;
  mainRange?: { from: string; to: string };
  /** READS-AFTER-LANDING: the caller lands one PR and its tests run again right after (landed-red-live.ts): what they only read may have moved. */
  readsLater?: boolean;
  /** NEW-RATCHET-ALONE: the check of the always-ratchets main gained gave no answer in time. With readsLater they run after the landing as well. */
  ratchetsLater?: boolean;
  /** The caller takes no GREEN older than its age limit: what main changed decides, not how many commits it moved (max_behind). Guarded files keep both. */
  ageBounded?: boolean;
  /** The tests the measurement ran beside the always-run ones, when it was not a landing check (which runs every test next to the change). */
  measuredTests?: readonly string[];
  /** DIRECTOR's decisions file (scenes; default = the live one). */
  decisions?: string;
  inspectOnly?: boolean; reserve?: boolean; check?: string; stateRoot?: string; waiverReason?: string; baseline?: boolean; recordedPatchId?: string;
};
type Evidence = {
  sameOwnChange: 'patch-id' | 'own-lines' | 'clean-merge' | 'irrelevant-descendant' | 'same-head' | null;
  mainFiles: string[]; overlap: string[];
  /** Shared files in security-4 or review-first paths that changed and must be re-reviewed. */
  rereviewPaths?: string[];
  /** Always-ratchets main gained since the measurement: the only checks the receipt does not answer. */
  newRatchets?: string[];
  /** …and those files alone need to run: no own file moved, and nothing here is measured in full first (gate, security, money, deletion, a customer's PC). */
  ratchetsAlone?: boolean;
  /** Tests next to the change that the measurement did not run. */
  unmeasuredTests?: string[];
  /** …and `tests` alone need to run: the always-run ones and the rest are answered (as ratchetsAlone). */
  testsAlone?: boolean;
  /** GREEN on this many different mains in a row: the tests that read what main changed are not run once more. */
  steadyGreens?: number;
  /** Tests that read what main changed: they run after landing. */
  readsLater?: string[];
  /** On a rerun: running these tests and the ratchets is enough. Absent = measure everything. */
  tests?: string[];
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
  if (paths === 'pr-own' && (kind === 'review-clear' || kind === 'pregate-green' || kind === 'cheap-check')) return [];
  if (typeof paths === 'string') throw Error('invalid scope');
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

/** `src/a.ts`, `src/a.test.ts` and `src/a.sim.test.ts` are one pair. */
const pairOf = (path: string) => path.replace(/(?:\.sim)?(?:\.(?:test|spec))?\.[cm]?[jt]sx?$/, '');
export const newRatchet = 'main gained an always-ratchet';
/** GREEN-KEEPS-WHEN-NO-FILE-IS-SHARED: how many hours a GREEN keeps when main only changed what a third file imports as well. */
export const KEEP_KEY = 'land-train.yaml#freshness.receipt_keep_h';
/** The tests of always-ratchets.yaml that `to` has and `from` had not. */
export function ratchetsGained(git: ReturnType<typeof gitAt>, from: string, to: string): string[] {
  const list = 'graphs/policies/always-ratchets.yaml';
  const always = (main: string): string[] => {
    const files = git(['ls-tree', '-r', '--name-only', '-z', main]);
    if (files.status !== 0) throw Error('unreadable tree');
    const tree = files.stdout.split('\0').filter(Boolean);
    if (!tree.includes(list)) return [];
    const text = git(['show', main + ':' + list]);
    if (text.status !== 0) throw Error('unreadable ratchet list');
    const globs = strings(parse(text.stdout).tests).map(p => new Glob(p));
    return tree.filter(f => globs.some(g => g.match(f)));
  };
  const before = new Set(always(from));
  return always(to).filter(f => !before.has(f));
}
export const READS_LATER_KEY = 'land-train.yaml#freshness.reads_after_landing';
const reads = 'main or the head changed what these tests read';
const notRun = 'the measurement left out tests next to the change';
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

function rerunKey(pr: number, head: string, check: string, runner = false) {
  return createHash('sha1').update(JSON.stringify([runner ? 'win-runner' : 'win', pr, head, check])).digest('hex');
}

// Only a validated exact receipt can supply a machine verdict. Audit rows never grant admission.
export function recordWinReplay(root: string, pr: number, head: string, check: string, result: string) {
  for (const runner of [false, true]) {
    const odi = rerunKey(pr, head, check, runner);
    const rows = readReceiptRows(receiptLedgerPath(root));
    const request = rows.reverse().find(r => r?.kind === 'carry' && r.odi === odi && r.status === 'rerun');
    if (!request) continue;
    const why = `${suppressed} · prior=${result} · ${request.why}`;
    if (rows.some(r => r?.odi === odi && r.status === suppressed && r.why === why)) continue;
    auditRow(root, pr, head, String(request.ref), odi, suppressed, why);
  }
}

function diffNames(git: ReturnType<typeof gitAt>, from: string, to: string): string[] {
  const r = git(['diff', '--no-renames', '--name-only', '-z', from, to]);
  if (r.status !== 0 || (r.stdout && !r.stdout.endsWith('\0')) || r.stdout.includes('\uFFFD')) throw Error('unreadable diff');
  return r.stdout.split('\0').filter(Boolean);
}

function sensitiveReviewPaths(files: readonly string[]): string[] {
  if (!files.length) return [];
  const norm = (f: string) => f.replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/^\/+/, '');
  const gate = strings(parse(readFileSync(join(policies, 'land-review-hold.yaml'), 'utf8')).require_review.gate_code_paths).map(p => new RegExp(p, 'iu'));
  const { security4Hits } = require('../../judge-butler/done-when.js') as typeof import('../../judge-butler/done-when.js');
  const sec4 = new Set(security4Hits(files.map(norm)).map(hit => hit.replace(/^[^:]+:/, '')));
  return files.filter(raw => {
    const f = norm(raw);
    return sec4.has(f) || gate.some(g => g.test(f)) || DEFAULT_CORE_PATHS.some(p => f.startsWith(p) || f.includes(p));
  });
}

function findLandedParent(
  git: ReturnType<typeof gitAt>,
  beforeMergeBase: string,
  afterMergeBase: string,
  oldHead: string,
  identity: ReceiptIdentityPolicy,
): { parentHead: string; otherMainCommits: string[] } | null {
  const mainList = git(['rev-list', '--first-parent', '--reverse', `${beforeMergeBase}..${afterMergeBase}`]);
  if (mainList.status !== 0) return null;
  const mainCommits = mainList.stdout.trim().split('\n').map(s => s.trim().toLowerCase()).filter(s => SHA40.test(s));
  if (!mainCommits.length) return null;
  const oldFiles = new Set(diffNames(git, beforeMergeBase, oldHead));
  if (!oldFiles.size) return null;

  const ancRes = git(['rev-list', '--reverse', '--max-count=200', `${beforeMergeBase}..${oldHead}`]);
  const ancList = ancRes.status === 0
    ? ancRes.stdout.trim().split('\n').map(s => s.trim().toLowerCase()).filter(s => SHA40.test(s) && s !== oldHead)
    : [];
  const mergeRes = git(['rev-list', '--merges', '--format=%P', `${beforeMergeBase}..${oldHead}`]);
  const mergeParents = mergeRes.status === 0
    ? mergeRes.stdout.split('\n').filter(l => !l.startsWith('commit ')).flatMap(l => l.trim().split(/\s+/).slice(1))
      .map(s => s.toLowerCase()).filter(s => SHA40.test(s) && s !== oldHead)
    : [];

  const isProperAncestor = (a: string, b: string) => a !== b && git(['merge-base', '--is-ancestor', a, b]).status === 0;
  const idCache = new Map<string, OwnIdentity>();
  const cachedId = (from: string, to: string) => {
    const key = `${from}\0${to}`;
    let id = idCache.get(key);
    if (!id) { id = identityAt(git, to, from, identity); idCache.set(key, id); }
    return id;
  };

  let currentBase = beforeMergeBase;
  let landedCount = 0;
  const otherMainCommits: string[] = [];

  for (const m of mainCommits) {
    const mFiles = diffNames(git, `${m}^`, m);
    if (!mFiles.length || !mFiles.some(f => oldFiles.has(f))) { otherMainCommits.push(m); continue; }
    const mId = cachedId(`${m}^`, m);
    if (!mId.ok || !mId.files) { otherMainCommits.push(m); continue; }

    const candidates: string[] = [];
    const msg = git(['log', '-1', '--format=%B', m]);
    if (msg.status === 0) {
      const prMatch = /\(#(\d+)\)|^PR:\s*#(\d+)/mu.exec(msg.stdout);
      const prNum = prMatch?.[1] ?? prMatch?.[2];
      if (prNum) {
        const ref = git(['rev-parse', '--verify', `refs/remotes/origin/pr/${prNum}^{commit}`]);
        const sha = ref.status === 0 ? ref.stdout.trim().toLowerCase() : '';
        if (SHA40.test(sha) && isProperAncestor(sha, oldHead)) candidates.push(sha);
      }
    }
    for (const p of mergeParents) if (!candidates.includes(p)) candidates.push(p);
    for (const a of ancList) if (!candidates.includes(a)) candidates.push(a);

    let matchedParent: string | null = null;
    for (const cand of candidates) {
      if (currentBase !== beforeMergeBase && !isProperAncestor(currentBase, cand)) continue;
      if (!isProperAncestor(cand, oldHead)) continue;
      const candId = cachedId(currentBase, cand);
      if (candId.ok && candId.files && (candId.patchId === mId.patchId || (identity.ownChangeLinesEqual && candId.lines === mId.lines))) {
        matchedParent = cand;
        break;
      }
    }
    if (matchedParent) {
      currentBase = matchedParent;
      landedCount++;
    } else {
      otherMainCommits.push(m);
    }
  }

  return landedCount > 0 ? { parentHead: currentBase, otherMainCommits } : null;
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
    const patterns = [...pathsFor(policy, kind), ...(policy.kinds[kind]?.also ?? [])];
    const paths = patterns.map(pattern => new Glob(pattern));
    // Waiver reason is display-only (must be readable text), never a verdict input: authority = baseline === true ⊕ runner baseline row.
    if ('waiverReason' in input || 'baseline' in input) {
      if (!waiverReason?.trim()) return 'unreadable waiver reason';
      if (input.baseline !== true || kind !== 'win') return 'non-baseline waiver';
      // #46942 r1 must: a reason that denies the baseline («not a baseline issue» · «기준선 아님») contradicts the key — the carry is
      // refused (fail closed). The reason never GRANTS a carry; it can only withhold one.
      if (deniesBaseline(waiverReason)) return 'waiver reason denies baseline';
    }
    if (!SHA40.test(oldHead) || !SHA40.test(newHead)) return 'invalid heads';
    const git = gitAt(repo);
    if (input.mainRange) {
      const { from, to } = input.mainRange;
      if (kind !== 'cheap-check' || !SHA40.test(from) || !SHA40.test(to)) return 'invalid main carry';
      const limit = policy.kinds[kind]?.max_behind;
      if (!limit || !/^[\w-]+\.yaml$/.test(limit.from)) return 'missing freshness policy';
      const values = parse(readFileSync(join(policies, limit.from), 'utf8'));
      const raw = limit.key.split('.').reduce((v, key) => v?.[key], values);
      if (!Number.isFinite(raw) || !Number.isFinite(values.freshness?.max_behind)) return 'invalid freshness policy';
      const maxBehind = Math.floor(Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, values.freshness.max_behind, raw)));
      if (git(['merge-base', '--is-ancestor', from, to]).status !== 0) return 'main is not a descendant';
      const count = git(['rev-list', '--count', from + '..' + to]);
      if (count.status !== 0 || !/^\d+$/.test(count.stdout.trim())) return 'main too far behind';
      const far = Number(count.stdout) > maxBehind;
      if (far && !input.ageBounded) return 'main too far behind';
      // GREEN-OUTLIVES-MAIN (대표 12-22): the PR's files, their paired tests and what the PR's tests read decide (RECEIPT-CARRY-READS). A blanket test/policy scope voided 360 of
      // 372 GREEN checks in one night while 8 of them shared a file with main. Continuous main verification backs this after landing.
      const names = (...args: string[]) => {
        const r = git([...args, '-z']);
        if (r.status !== 0 || (r.stdout && !r.stdout.endsWith('\0')) || r.stdout.includes('\uFFFD')) throw Error('unreadable diff');
        return r.stdout.split('\0').filter(Boolean);
      };
      const bases = [git(['merge-base', from, oldHead]), git(['merge-base', to, newHead])].map(r => r.status === 0 ? r.stdout.trim() : '');
      if (bases.some(b => !SHA40.test(b))) return 'main diff unmeasured';
      const own = names('diff', '--no-renames', '--name-only', bases[1]!, newHead);
      if (!own.length) return 'main diff unmeasured';
      const pairs = new Set(own.map(pairOf));
      evidence.mainFiles = names('diff', '--no-renames', '--name-only', from, to);
      evidence.overlap = landOverlap({ files: [...own, ...evidence.mainFiles.filter(f => pairs.has(pairOf(f)))] }, { files: evidence.mainFiles }).paths;
      // A merged head: what its author or a conflict's resolution changed, against the head that was measured.
      let edited: string[] = [];
      if (oldHead !== newHead) {
        const was = ownLines(git, bases[0]!, oldHead), now = ownLines(git, bases[1]!, newHead);
        edited = [...new Set([...was.keys(), ...now.keys()])].filter(f => was.get(f) !== now.get(f));
      }
      const touched = [...new Set([...edited, ...evidence.overlap])];
      const hold = parse(readFileSync(join(policies, 'land-review-hold.yaml'), 'utf8')).require_review, regs = (v: unknown) => strings(v).map(p => new RegExp(p, 'i'));
      const gate = regs(hold.gate_code_paths);
      const { security4Hits } = require('../../judge-butler/done-when.js') as typeof import('../../judge-butler/done-when.js');
      // Gate and security code never goes by a list: once anything it reads moved, everything runs.
      const strict = own.some(f => gate.some(g => g.test(f))) || security4Hits(own).length > 0;
      const { keptFile } = require('../fleet-conductor/light-repair.js') as typeof import('../fleet-conductor/light-repair.js');
      if (far && (strict || keptFile(own))) return 'main too far behind';
      if (touched.length && strict) return 'gate or security code changed or overlaps main';
      if (touched.some(f => !isCode(f))) return evidence.overlap.length ? 'main touches relevant paths' : ownDiff;
      const tree = mergedTree(git, to, newHead);
      if (!tree) return 'conflict with main';
      const reach = reachOf(git, tree, [...new Set([...own, ...edited])], evidence.mainFiles);
      const reached = reach.reached([...new Set([...evidence.mainFiles, ...touched])]);
      if (touched.length && !reached.length) return evidence.overlap.length ? 'main touches relevant paths' : ownDiff;
      evidence.newRatchets = ratchetsGained(git, from, to);
      if (!strict && (reached.length || evidence.newRatchets.length)) evidence.tests = reached;
      const need = policy.kinds[kind]?.steady_greens, later = input.readsLater && !strict, root = input.stateRoot ?? effectiveInstanceRoot();
      const first = regs(hold.review_first.paths), skip = regs(hold.review_first.skip);
      const plain = !strict && !touched.length && !keptFile(own) && !own.some(f => !skip.some(x => x.test(f)) && first.some(x => x.test(f)));
      const mayWait = (): boolean => !!later && plain && opsNumber(READS_LATER_KEY, root) > 0;
      if (plain && evidence.newRatchets.length) evidence.ratchetsAlone = true;
      const left = input.measuredTests ? reach.near.filter(t => !input.measuredTests!.includes(t)) : [];
      if (left.length) {
        evidence.unmeasuredTests = left;
        if (strict) return notRun;
        evidence.tests = [...new Set([...left, ...(mayWait() ? [] : reached), ...evidence.newRatchets])];
        if (plain) evidence.testsAlone = true;
        return notRun;
      }
      if (reached.length) {
        // Security, money, deletion and what a customer's PC receives are measured on the newest main every time.
        if (touched.length || keptFile(own) || !(need || later)) return reads;
        // READS-AFTER-LANDING (DIRECTOR 12-24): of 24 GREENs, five minutes later main had moved on a file only the tests read for 11, and on none for 5.
        // The hand line lands both. Of one PR, none of whose own files moved, those tests run after the landing, and it is taken back if they are red.
        // What is reviewed before it lands (secrets, permissions, money, deletion, a customer's PC) is measured before it lands as well.
        if (mayWait()) {
          evidence.readsLater = [...reached, ...evidence.newRatchets];
          evidence.tests = evidence.newRatchets.length ? [] : undefined;
          if (evidence.newRatchets.length && !input.ratchetsLater) return newRatchet;
          evidence.tests = undefined;
          evidence.sameOwnChange = 'same-head';
          return null;
        }
        if (!need) return reads;
        const greens = greenMainsInARow(root, pr, newHead, from, strict);
        if (greens < Math.max(2, need)) return reads;
        const why = strict ? gateStandsWhy({ git, root, pr, head: newHead, base: bases[1]!, main: to, own, decisions: input.decisions }) : null;
        if (why) return `${reads}; ${why}`;
        evidence.steadyGreens = greens;
        evidence.tests = evidence.newRatchets.length ? [] : undefined;
      }
      if (evidence.newRatchets.length) {
        if (!input.ratchetsLater || !mayWait()) return newRatchet;
        evidence.readsLater = [...evidence.newRatchets]; evidence.tests = undefined;
      }
      evidence.sameOwnChange = 'same-head';
      return null;
    }
    if (oldHead === newHead) return 'invalid heads';
    const identity = loadReceiptIdentityPolicy();
    if ((kind === 'review-clear' || kind === 'pregate-green') && !identity.carry[kind]) return 'identity carry disabled';
    const before = ownBase(git, oldHead, identity);
    const after = ownBase(git, newHead, identity);
    if (!before.ok || !after.ok || before.main !== after.main) return 'main or head unmeasured';
    if (input.baseline && !runnerBaseline(input.stateRoot ?? effectiveInstanceRoot(), pr, oldHead, before.mergeBase)) {
      return 'no matching runner baseline for PR failures';
    }
    const stacked = before.mergeBase !== after.mergeBase
      ? findLandedParent(git, before.mergeBase, after.mergeBase, before.head, identity)
      : null;
    if (stacked) {
      const a = identityAt(git, before.head, stacked.parentHead, identity);
      const b = identityAt(git, after.head, after.mergeBase, identity);
      if (!a.ok || !b.ok || !a.files || !b.files) return 'own change unmeasured';
      if (input.recordedPatchId !== undefined) {
        // The receipt predates the parent's landing: its base still includes the parent change.
        // Authenticate that original measurement separately from the child's own-change comparison.
        const recorded = identityAt(git, before.head, before.mergeBase, identity);
        if (!recorded.ok || !recorded.files) return 'receipt change unmeasured';
        if (recorded.patchId !== input.recordedPatchId) return 'receipt patch mismatch';
      }
      patchId = b.patchId;
      const match = compareIdentity(a, b, identity);
      if (!match.same) return ownDiff;
      const mt = git(['merge-tree', '--write-tree', '--no-messages', `--merge-base=${stacked.parentHead}`, before.head, after.mergeBase]);
      const merged = mt.status === 0 ? mt.stdout.split('\n')[0]?.trim().toLowerCase() ?? '' : '';
      const actual = git(['rev-parse', '--verify', `${after.head}^{tree}`]);
      const actualTree = actual.status === 0 ? actual.stdout.trim().toLowerCase() : '';
      if (!SHA40.test(merged) || !SHA40.test(actualTree) || actualTree !== merged) return ownDiff;
      const ownFiles = diffNames(git, stacked.parentHead, before.head);
      const otherMainFiles = [...new Set(stacked.otherMainCommits.flatMap(c => diffNames(git, `${c}^`, c)))];
      const impact = landOverlap({ head: before.head, files: ownFiles }, { head: after.mergeBase, files: otherMainFiles }, git, patterns);
      evidence.mainFiles = otherMainFiles;
      evidence.overlap = impact.paths;
      if (impact.verdict !== 'disjoint') {
        if (kind !== 'review-clear') return 'main touches relevant paths';
        const sensitive = sensitiveReviewPaths(impact.paths);
        if (sensitive.length) {
          evidence.rereviewPaths = sensitive;
          return 'main touches security-4 or review-first paths';
        }
      }
      evidence.sameOwnChange = match.via === 'patch-id' ? 'patch-id' : 'own-lines';
      return null;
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
  try {
    failure = measure();
    // GUARDED-REPAIR: the fleet repaired a guarded pull request between these heads: nothing older counts for the new one.
    if (!failure && oldHead !== newHead && guardedRepairBetween(gitAt(repo), oldHead, newHead) !== false) failure = 'a guarded repair since then needs its own proof';
  } catch { failure = 'policy or git unreadable'; }
  const verdict = failure ? 'rerun' : 'carry';
  const why = [kind, failure ?? evidence.sameOwnChange, evidence.steadyGreens && `green on ${evidence.steadyGreens} mains in a row`, evidence.tests && `tests=${evidence.tests.length}`, waiverReason].filter(Boolean).join(' · ').replace(/[\r\n]+/g, ' ');
  try {
    const root = input.stateRoot ?? effectiveInstanceRoot();
    if (kind === 'win' && failure === ownDiff && rerun) {
      // Admission, fingerprints and the pre-write check must not spend the runner's reservation.
      if (input.inspectOnly) return { verdict, why, evidence };
      const positive = (n: number) => Math.max(1, Math.min(Number.MAX_SAFE_INTEGER, Math.trunc(n) || 1));
      const limit = positive(rerun.limit);
      const windowMs = positive(rerun.window_seconds) * 1000;
      const odi = rerunKey(pr, newHead, input.check ?? winCheck, input.reserve === true);
      const outcome = auditRow(root, pr, newHead, oldHead, odi, verdict, why, { limit, windowMs });
      if (outcome.twin) {
        const cause = `${suppressed} · prior=rerun · ${outcome.id} · ${why}`;
        auditRow(root, pr, newHead, oldHead, odi, suppressed, cause);
        return { verdict: 'suppressed', why: cause, evidence };
      }
    } else {
      // Other refusals still have a distinct audit per decision.
      auditRow(root, pr, newHead, input.mainRange?.from ?? oldHead, createHash('sha1').update(randomUUID()).digest('hex'), verdict, why);
    }
    if (verdict === 'carry') {
      const { appendLedger } = require('../../land-graph/land-graph.js') as typeof import('../../land-graph/land-graph.js');
      appendLedger(root, { at: new Date().toISOString(), mode: 'live', event: 'receipt.carried', pr, head: newHead,
        from_head: oldHead, to_head: newHead, ...(input.mainRange ? { carriedFrom: input.mainRange.from, main: input.mainRange.to } : {}), kind, patch_id: patchId, via: evidence.sameOwnChange! });
    }
  } catch { return { verdict: 'rerun', why: 'carry audit unavailable', evidence: { ...evidence, tests: undefined } }; }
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
export function carryAcrossMain(across: Pick<AcrossMain, 'stands' | 'measured'>, regate: () => RegateState): MainCarry {
  if (across.stands) return { verdict: 'carry', why: `main ${across.measured} since pregate · carried (train check on current main)` };
  const state = regate();
  if (state === 'done') return { verdict: 'carry', why: 'main overlapping since pregate · re-gate already done · carried' };
  if (state === 'failed') return { verdict: 'aside', why: 'main overlapping since pregate · re-gate failed (desk retries spent) · repair lane' };
  return { verdict: 'rerun', why: 'Main impact since pregate' };
}
