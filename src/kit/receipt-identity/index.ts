/**
 * LAND-SMART-RECEIPT-PATCHID (0.4.6 P0 · 12-05 «스마트 영수증 바로») — the one receipt identity every land receipt keys on.
 *
 * S: a review PASS / FAIL, an OP / CROWN waiver and a pregate GREEN were bound to the head sha, so a main merge (new sha, same
 *    PR change) threw them away: the review runner re-reviewed into the r5 cap, the train waited on a review that already
 *    existed, and a FAIL could be dodged by merging main. Pregate GREEN already carried by patch-id (PATCHID-1127) — the
 *    other receipts did not.
 * C: «which head was measured» was used as «which change was measured».
 * A: identity = the PR-own diff of `head` = diff(merge-base(main, head), head), keyed by its `git patch-id` (`--verbatim`
 *    when whitespace counts) — or, when the policy allows, by its own change lines (the `+`/`-` lines with file headers,
 *    context dropped: main editing a neighbouring line does not change the PR). A receipt of `oldHead` stands for `newHead`
 *    iff the identities are equal. Anything unreadable (head missing, patch-id failing) = changed (fail closed) and is
 *    reported through `onUnmeasured`. Policy = graphs/policies/land-review-hold.yaml `identity:`.
 * 세 얼굴: 관측 = land ledger `receipt.carried {from_head, to_head, patch_id, kind}` ⊕ `review.identity-unmeasured` ·
 *          판단 근거 = the YAML ⊕ git · 수복과 인계 = an own-diff change invalidates → pregate / review the new head.
 */
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import type { GitRun } from '../../git-fs/smart-run.js';
import { ownChangeLines, patchIdFromOutput, SHA40 } from '../smart-merge/delta.js';

export const RECEIPT_IDENTITY_POLICY_FILE = resolve(import.meta.dir, '../../../graphs/policies/land-review-hold.yaml');

export type ReceiptKind = 'review-clear' | 'review-fail' | 'waiver' | 'pregate-green';

export interface ReceiptIdentityPolicy {
  /** Only `patch-id` today (the key name is in the YAML so a reader sees what the identity is). */
  readonly key: 'patch-id';
  /** true = a whitespace-only change is a change (`patch-id --verbatim`) · false = `patch-id --stable` (whitespace ignored). */
  readonly whitespaceCounts: boolean;
  /** true = equal own change lines (context dropped) also make the identity equal (main edited a neighbouring line). */
  readonly ownChangeLinesEqual: boolean;
  /** The main ref the merge-base is taken against. */
  readonly mainRef: string;
  /** Which receipt kinds carry to a head of equal identity. */
  readonly carry: Readonly<Record<ReceiptKind, boolean>>;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const KINDS: readonly ReceiptKind[] = ['review-clear', 'review-fail', 'waiver', 'pregate-green'];

/** Parse the `identity:` section of the policy YAML text — every key required (a missing knob is an error). */
export function parseReceiptIdentityPolicy(text: string): ReceiptIdentityPolicy {
  const root = parse(text) as unknown;
  const p = isObj(root) ? root.identity : undefined;
  if (!isObj(p)) throw new Error('receipt identity policy: identity section missing');
  if (p.key !== 'patch-id') throw new Error('receipt identity policy: identity.key must be patch-id');
  for (const k of ['whitespace_counts', 'own_change_lines_equal'] as const) if (typeof p[k] !== 'boolean') throw new Error(`receipt identity policy: identity.${k} must be true/false`);
  if (typeof p.main_ref !== 'string' || !p.main_ref.trim()) throw new Error('receipt identity policy: identity.main_ref missing');
  const c = p.carry;
  if (!isObj(c)) throw new Error('receipt identity policy: identity.carry missing');
  const carry = {} as Record<ReceiptKind, boolean>;
  for (const k of KINDS) {
    const v = c[k.replace('-', '_')];
    if (typeof v !== 'boolean') throw new Error(`receipt identity policy: identity.carry.${k.replace('-', '_')} must be true/false`);
    carry[k] = v;
  }
  return { key: 'patch-id', whitespaceCounts: p.whitespace_counts as boolean, ownChangeLinesEqual: p.own_change_lines_equal as boolean, mainRef: p.main_ref, carry };
}

let cache: { path: string; mtimeMs: number; policy: ReceiptIdentityPolicy } | null = null;
/** The live identity policy (re-read when the file changes). Throws when unreadable — callers treat that as «changed». */
export function loadReceiptIdentityPolicy(path = process.env.ELANOUS_LAND_REVIEW_HOLD_POLICY ?? RECEIPT_IDENTITY_POLICY_FILE): ReceiptIdentityPolicy {
  const m = statSync(path).mtimeMs;
  if (cache && cache.path === path && cache.mtimeMs === m) return cache.policy;
  const policy = parseReceiptIdentityPolicy(readFileSync(path, 'utf8'));
  cache = { path, mtimeMs: m, policy };
  return policy;
}

export type OwnIdentity =
  | { readonly ok: true; readonly head: string; readonly mergeBase: string; readonly patchId: string; readonly lines: string; readonly files: number }
  | { readonly ok: false; readonly reason: string };

const EMPTY = 'empty';
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

function rev(git: GitRun, ref: string): string | null {
  const r = git(['rev-parse', '--verify', `${ref}^{commit}`]);
  const s = r.stdout.trim().toLowerCase();
  return r.status === 0 && SHA40.test(s) ? s : null;
}

/** `head` resolved ⊕ its merge-base with the policy's main ref (what the identity is measured against). */
export function ownBase(git: GitRun, head: string, policy: ReceiptIdentityPolicy): { ok: true; head: string; mergeBase: string } | { ok: false; reason: string } {
  try {
    const h = rev(git, head);
    if (!h) return { ok: false, reason: `head ${head.slice(0, 12)} unreadable` };
    const m = rev(git, policy.mainRef);
    if (!m) return { ok: false, reason: `${policy.mainRef} unreadable` };
    const mb = git(['merge-base', m, h]);
    const mergeBase = mb.stdout.trim().toLowerCase();
    if (mb.status !== 0 || !SHA40.test(mergeBase)) return { ok: false, reason: 'no merge-base with main' };
    return { ok: true, head: h, mergeBase };
  } catch (e) {
    return { ok: false, reason: `identity error: ${String(e).slice(0, 120)}` };
  }
}

/** The identity of `head`'s PR-own diff (diff(merge-base(main, head), head)). Never throws. */
export function ownIdentity(git: GitRun, head: string, policy: ReceiptIdentityPolicy): OwnIdentity {
  const b = ownBase(git, head, policy);
  return b.ok ? identityAt(git, b.head, b.mergeBase, policy) : b;
}

/** The identity of the change `mergeBase..h` (both resolved shas). Never throws. */
export function identityAt(git: GitRun, h: string, mergeBase: string, policy: ReceiptIdentityPolicy): OwnIdentity {
  try {
    const d = git(['diff', '--no-ext-diff', '--no-color', '--binary', '--no-renames', mergeBase, h]);
    if (d.status !== 0) return { ok: false, reason: `diff ${mergeBase.slice(0, 12)}..${h.slice(0, 12)} failed` };
    const diff = d.stdout;
    const files = (diff.match(/^diff --git /gmu) ?? []).length;
    if (!diff.trim()) return { ok: true, head: h, mergeBase, patchId: EMPTY, lines: EMPTY, files: 0 };
    const pid = git(['patch-id', policy.whitespaceCounts ? '--verbatim' : '--stable'], { input: diff.endsWith('\n') ? diff : `${diff}\n` });
    const patchId = pid.status === 0 ? patchIdFromOutput(pid.stdout) : null;
    if (!patchId) return { ok: false, reason: `patch-id failed (${(pid.stderr || `rc ${pid.status}`).trim().slice(0, 120)})` };
    // A binary patch has no +/- lines to compare: its identity is the patch-id alone (the own-change-lines fallback is off).
    const binary = /^(?:GIT binary patch|Binary files )/mu.test(diff);
    const own = ownChangeLines(diff);
    const lines = binary ? `binary:${patchId}` : sha256(policy.whitespaceCounts ? own : own.replace(/[ \t\r]+/gu, ''));
    return { ok: true, head: h, mergeBase, patchId, lines, files };
  } catch (e) {
    return { ok: false, reason: `identity error: ${String(e).slice(0, 120)}` };
  }
}

export type IdentityMatch =
  | { readonly same: true; readonly via: 'same-head' | 'patch-id' | 'own-change-lines'; readonly patchId: string }
  | { readonly same: false; readonly unmeasured: boolean; readonly reason: string };

/** Do `oldHead` and `newHead` carry the same PR-own change? Unreadable = not the same (`unmeasured: true`). */
export function compareIdentity(a: OwnIdentity, b: OwnIdentity, policy: ReceiptIdentityPolicy): IdentityMatch {
  if (!a.ok) return { same: false, unmeasured: true, reason: `old: ${a.reason}` };
  if (!b.ok) return { same: false, unmeasured: true, reason: `new: ${b.reason}` };
  if (a.head === b.head) return { same: true, via: 'same-head', patchId: b.patchId };
  if (a.patchId === b.patchId) return { same: true, via: 'patch-id', patchId: b.patchId };
  if (policy.ownChangeLinesEqual && a.lines === b.lines) return { same: true, via: 'own-change-lines', patchId: b.patchId };
  return { same: false, unmeasured: false, reason: 'PR-own diff changed' };
}

export interface ReceiptIdentity {
  /** Memoized identity of a head (heads are immutable; main only matters through the merge-base, which a head fixes). */
  of(head: string): OwnIdentity;
  /** Memoized comparison; an unmeasured side is reported once through `onUnmeasured`. */
  same(oldHead: string, newHead: string): IdentityMatch;
  /** Does a receipt of `kind` measured on `oldHead` stand for `newHead`? (policy carry switch ⊕ identity) */
  carries(kind: ReceiptKind, oldHead: string, newHead: string): IdentityMatch;
}

/**
 * The shared identity door (land graph decide · train intake / review node · pregate receipt reuse · `eln self review`).
 * `ensure(head)` may fetch a missing head before it is read (the land graph fetches `pull/N/head`).
 */
export function createReceiptIdentity(o: {
  readonly git: GitRun; readonly policy: () => ReceiptIdentityPolicy;
  readonly ensure?: (head: string) => void;
  readonly onUnmeasured?: (head: string, reason: string) => void;
  /** How long an unreadable head stays unreadable before it is read again (default 10 min). */
  readonly retryMs?: number;
}): ReceiptIdentity {
  const ids = new Map<string, OwnIdentity>();
  const failed = new Map<string, { at: number; id: OwnIdentity }>();
  const reported = new Set<string>();
  const of = (head: string): OwnIdentity => {
    const h = head.toLowerCase();
    let policy: ReceiptIdentityPolicy;
    try { policy = o.policy(); } catch (e) { return { ok: false, reason: `policy unreadable: ${String(e).slice(0, 120)}` }; }
    // A failure is remembered for a while (a gone head would otherwise be fetched on every land tick); then retried.
    const fk = `${h}\0${policy.mainRef}\0${policy.whitespaceCounts}`;
    const miss = failed.get(fk);
    if (miss && Date.now() - miss.at < (o.retryMs ?? 600_000)) return miss.id;
    try { o.ensure?.(h); } catch { /* the read below reports the missing head */ }
    // The identity is cached on everything it is computed from: the head ⊕ its merge-base with main (re-read every call, one
    // git call — a moved main that moves the merge-base re-measures) ⊕ the whitespace knob.
    const b = ownBase(o.git, h, policy);
    const k = b.ok ? `${b.head}\0${b.mergeBase}\0${policy.whitespaceCounts}` : fk;
    const hit = ids.get(k);
    if (hit) return hit;
    const id = b.ok ? identityAt(o.git, b.head, b.mergeBase, policy) : b;
    if (id.ok) ids.set(k, id);
    else failed.set(fk, { at: Date.now(), id });
    if (!id.ok && !reported.has(fk)) { reported.add(fk); try { o.onUnmeasured?.(h, id.reason); } catch { /* observation only */ } }
    return id;
  };
  const same = (oldHead: string, newHead: string): IdentityMatch => {
    if (oldHead.toLowerCase() === newHead.toLowerCase()) return { same: true, via: 'same-head', patchId: '' };
    let policy: ReceiptIdentityPolicy;
    try { policy = o.policy(); } catch (e) { return { same: false, unmeasured: true, reason: `policy unreadable: ${String(e).slice(0, 120)}` }; }
    return compareIdentity(of(oldHead), of(newHead), policy);
  };
  return {
    of, same,
    carries(kind, oldHead, newHead) {
      if (oldHead.toLowerCase() === newHead.toLowerCase()) return { same: true, via: 'same-head', patchId: '' };
      let policy: ReceiptIdentityPolicy;
      try { policy = o.policy(); } catch (e) { return { same: false, unmeasured: true, reason: `policy unreadable: ${String(e).slice(0, 120)}` }; }
      if (!policy.carry[kind]) return { same: false, unmeasured: false, reason: `identity.carry.${kind} off` };
      return same(oldHead, newHead);
    },
  };
}

/** One `receipt.carried` observation (dedupe key = pr ⊕ kind ⊕ from ⊕ to). */
export interface ReceiptCarried { readonly pr: number; readonly kind: ReceiptKind; readonly from_head: string; readonly to_head: string; readonly patch_id: string; readonly via: string }

/** Wrap a sink so the same carry is written once per process (the land graph re-decides every tick). */
export function carriedOnce(sink: (c: ReceiptCarried) => void): (c: ReceiptCarried) => void {
  const seen = new Set<string>();
  return (c) => {
    const k = `${c.pr}\0${c.kind}\0${c.from_head}\0${c.to_head}`;
    if (seen.has(k)) return;
    seen.add(k);
    try { sink(c); } catch { /* observation only */ }
  };
}
