// LAND-TRAIN-HOLD-REVIEW-REQUIRED (0.4.6 P0 · 12-05 incident) — the one review admission gate of the land graph and the land
// train. Policy = graphs/policies/land-review-hold.yaml (this file holds no numbers or names of its own).
//
// S: #42819 · #42826 · #42831 landed with a same-head review FAIL, #42829 with no review — every light pregate receipt said
//    security=REVIEW_REQUIRED. The PR triage readied OP's blocking drafts; the train overruled a FAIL and let a later WARN by a
//    second reviewer clear a head that had failed.
// A: reviewAdmission() — pure: held mark → hold · review not required → admit · waiver on this head → admit · a FAIL on this head
//    → blocked until a new head clears · a clear review of this head (or of an older head with the same PR-own diff) → admit ·
//    else review-required. Live readers below: the review ledger (every result row, not only the latest), the legacy review-results
//    files, the waiver ledger, the pregate receipt's `security` block.
// 세 얼굴: 관측 = decision cls review-required / review-must-fix / held ⊕ train.review-blocked · 판단 근거 = the YAML ⊕ ledgers ·
//          수복과 인계 = new head ⊕ review, or `eln land graph waive-review` (CROWN / OP).
import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { security4Hits } from '../judge-butler/done-when.js';
import type { IdentityMatch, ReceiptKind } from '../kit/receipt-identity/index.js';

export const LAND_REVIEW_HOLD_POLICY_FILE = resolve(import.meta.dir, '../../graphs/policies/land-review-hold.yaml');

export interface ReviewHoldPolicy {
  readonly requireStatuses: readonly string[];
  readonly minCandidates: number;
  readonly security4PathContact: boolean;
  readonly clearVerdicts: readonly string[];
  readonly failVerdicts: readonly string[];
  readonly failBlocksHead: boolean;
  readonly waiverLedger: string;
  readonly waiverActors: readonly string[];
  /** LAND-REVIEW-WAIVER-DELEGATION: `by` prefix of a waiver written by a signed standing delegation (graphs/policies/
   *  review-waiver-delegation.yaml · only src/land-graph/review-waiver.ts writes it) · null = delegated waivers not admitted. */
  readonly delegatedActorPrefix: string | null;
  /** The signed delegations a `DELEGATION:<id>` row must name (graphs/policies/review-waiver-delegation.yaml · read through
   *  waiver.delegation_policy): the row counts only when its id is listed and it was written inside [granted_at, expires_at). */
  readonly delegations: readonly DelegationWindow[];
  /** Waiver `via` values that stand for their exact head only — never carried to another head of the same PR-own diff
   *  (a Telegram YES signs exactly the head on the card). */
  readonly headExactVia: readonly string[];
  readonly heldLabels: readonly string[];
  readonly heldTitleMarkers: readonly string[];
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
function strs(o: Record<string, unknown>, key: string, where: string): string[] {
  const v = o[key];
  if (!Array.isArray(v) || v.some(x => typeof x !== 'string')) throw new Error(`land-review-hold policy: ${where}${key} must be a list of strings`);
  return v as string[];
}
function bool(o: Record<string, unknown>, key: string, where: string): boolean {
  if (typeof o[key] !== 'boolean') throw new Error(`land-review-hold policy: ${where}${key} must be true/false`);
  return o[key] as boolean;
}
function sect(o: Record<string, unknown>, key: string): Record<string, unknown> {
  if (!isObj(o[key])) throw new Error(`land-review-hold policy: ${key} section missing`);
  return o[key] as Record<string, unknown>;
}

export interface DelegationWindow { readonly id: string; readonly grantedAt: string; readonly expiresAt: string }
/** The delegation windows of the review-waiver delegation policy (id · granted_at · expires_at only · malformed rows dropped). */
export function parseDelegationWindows(text: string): DelegationWindow[] {
  const p = parse(text) as { delegations?: unknown } | null;
  if (!Array.isArray(p?.delegations)) return [];
  return p.delegations.flatMap((d) => {
    if (!isObj(d) || typeof d.id !== 'string' || typeof d.granted_at !== 'string' || typeof d.expires_at !== 'string') return [];
    if (!Number.isFinite(Date.parse(d.granted_at)) || !Number.isFinite(Date.parse(d.expires_at))) return [];
    return [{ id: d.id.toLowerCase(), grantedAt: d.granted_at, expiresAt: d.expires_at }];
  });
}

/** Parse the YAML text — every key is required (a missing knob is an error, never a silent default). `delegationsText` = the
 *  delegation policy named by waiver.delegation_policy (loadReviewHoldPolicy reads it · tests pass it literally). */
export function parseReviewHoldPolicy(text: string, opts: { delegationsText?: string } = {}): ReviewHoldPolicy {
  const p = parse(text) as unknown;
  if (!isObj(p)) throw new Error('land-review-hold policy: not a mapping');
  const req = sect(p, 'require_review');
  const waiver = sect(p, 'waiver');
  const held = sect(p, 'held');
  const min = req.min_candidates;
  if (typeof min !== 'number' || !Number.isInteger(min) || min < 0) throw new Error('land-review-hold policy: require_review.min_candidates must be an integer ≥ 0');
  if (typeof waiver.ledger !== 'string' || !waiver.ledger.trim()) throw new Error('land-review-hold policy: waiver.ledger missing');
  return {
    requireStatuses: strs(req, 'pregate_status', 'require_review.'),
    minCandidates: min,
    security4PathContact: bool(req, 'security4_path_contact', 'require_review.'),
    clearVerdicts: strs(p, 'clear_verdicts', '').map(s => s.toLowerCase()),
    failVerdicts: strs(p, 'fail_verdicts', '').map(s => s.toLowerCase()),
    failBlocksHead: bool(p, 'fail_blocks_head', ''),
    waiverLedger: waiver.ledger,
    waiverActors: strs(waiver, 'actors', 'waiver.').map(s => s.toUpperCase()),
    delegatedActorPrefix: waiver.delegated_actor_prefix === undefined ? null
      : typeof waiver.delegated_actor_prefix === 'string' && waiver.delegated_actor_prefix.trim() ? waiver.delegated_actor_prefix.trim().toUpperCase()
      : (() => { throw new Error('land-review-hold policy: waiver.delegated_actor_prefix must be a non-empty string'); })(),
    delegations: opts.delegationsText ? parseDelegationWindows(opts.delegationsText) : [],
    headExactVia: waiver.head_exact_via === undefined ? [] : strs(waiver, 'head_exact_via', 'waiver.'),
    heldLabels: strs(held, 'labels', 'held.'),
    heldTitleMarkers: strs(held, 'title_markers', 'held.').map(s => s.toLowerCase()),
  };
}

let policyCache: { key: string; policy: ReviewHoldPolicy } | null = null;
/** The live policy (re-read when the file or the delegation policy it names changes). Throws when unreadable — callers fail closed. */
export function loadReviewHoldPolicy(path = process.env.ELANOUS_LAND_REVIEW_HOLD_POLICY ?? LAND_REVIEW_HOLD_POLICY_FILE): ReviewHoldPolicy {
  const text = readFileSync(path, 'utf8');
  const named = (parse(text) as { waiver?: { delegation_policy?: unknown } } | null)?.waiver?.delegation_policy;
  const delegationPath = typeof named === 'string' && named.trim() ? resolve(import.meta.dir, '../..', named) : null;
  // The cache key covers both files: a revoked or narrowed delegation is seen by a long-running process on its next call.
  const key = `${path}:${statSync(path).mtimeMs}:${delegationPath ? `${delegationPath}:${statSync(delegationPath).mtimeMs}` : '-'}`;
  if (policyCache && policyCache.key === key) return policyCache.policy;
  const delegationsText = delegationPath ? readFileSync(delegationPath, 'utf8') : undefined;
  const policy = parseReviewHoldPolicy(text, delegationsText ? { delegationsText } : {});
  policyCache = { key, policy };
  return policy;
}

/** One completed review of one head. */
export interface ReviewRecord { readonly head: string; readonly verdict: string; readonly reviewer: string; readonly at: string }
/** One waiver row (CROWN / OP) for one head. */
export interface ReviewWaiver {
  readonly pr: number; readonly head: string; readonly by: string; readonly reason: string; readonly at: string;
  /** LAND-REVIEW-WAIVER-DELEGATION: signing surface (tty · telegram · policy) and its reference (decision id ⊕ message id · delegation id). */
  readonly via?: string; readonly ref?: string;
  /** Where the reason came from (ai = the AI draft as is · custom = typed or a chip · template = the AI failed) ⊕ the AI draft. */
  readonly reasonSource?: 'ai' | 'custom' | 'template'; readonly aiDraft?: string;
}
/** Is `by` a signer the policy admits (CROWN / OP · or a delegated waiver when the policy names the prefix)? */
export function isWaiverActor(by: string, policy: ReviewHoldPolicy, at?: string): boolean {
  const u = by.toUpperCase();
  if (policy.waiverActors.includes(u)) return true;
  if (!policy.delegatedActorPrefix || !u.startsWith(policy.delegatedActorPrefix)) return false;
  // A delegated row names a signed delegation of the policy and was written while it was in force — any other id is refused.
  const id = u.slice(policy.delegatedActorPrefix.length).toLowerCase();
  const d = policy.delegations.find(x => x.id === id);
  const t = at ? Date.parse(at) : NaN;
  return !!d && Number.isFinite(t) && Date.parse(d.grantedAt) <= t && t < Date.parse(d.expiresAt);
}
/** The pregate receipt's security block · `unreadable` = a receipt was named but its security block could not be read (fail closed). */
export type PregateSecurity = { readonly status: string; readonly candidates: number } | 'unreadable';

export interface ReviewHoldFacts {
  readonly pr: number;
  readonly head: string;
  readonly title: string;
  readonly labels: readonly string[];
  readonly files: readonly string[];
  /** A land hold on file (holds.json · JUD veto) — null = none. */
  readonly landHold: string | null;
  /** null = no receipt (the land graph waits on the receipt itself) · 'unreadable' = named but unreadable → review required. */
  readonly pregateSecurity: PregateSecurity | null;
  /** Every completed review of this PR, any head, oldest first. */
  readonly reviews: readonly ReviewRecord[];
  readonly waivers: readonly ReviewWaiver[];
  /** LAND-SMART-RECEIPT-PATCHID: does a receipt of `kind` measured on `oldHead` stand for the current head? (kit/receipt-identity:
   *  same PR-own diff identity ⊕ the policy's carry switch · unreadable = not the same). */
  carries(kind: ReceiptKind, oldHead: string): IdentityMatch;
}

/** The receipt an admission rests on when it was measured on an older head of the same identity (→ `receipt.carried`). */
export interface CarriedReceipt { readonly kind: ReceiptKind; readonly fromHead: string; readonly patchId: string; readonly via: string }

export type ReviewAdmission =
  | { readonly admit: true; readonly why: string; readonly via: 'not-required' | 'waiver' | 'clear' | 'carried'; readonly carried?: CarriedReceipt }
  | { readonly admit: false; readonly cls: 'held' | 'review-fail' | 'review-required'; readonly why: string; readonly carried?: CarriedReceipt };

/** The explicit hold mark of a PR (label · title marker) — null = none. */
export function heldMark(pr: { readonly title: string; readonly labels?: readonly string[] }, policy: ReviewHoldPolicy): string | null {
  const label = (pr.labels ?? []).find(l => policy.heldLabels.includes(l));
  if (label) return `label ${label}`;
  const t = pr.title.toLowerCase();
  const marker = policy.heldTitleMarkers.find(m => t.includes(m));
  return marker ? `title ${marker}` : null;
}

/** Does this PR need a clearing review before it lands? */
export function reviewRequired(f: Pick<ReviewHoldFacts, 'pregateSecurity' | 'files'>, policy: ReviewHoldPolicy): string | null {
  if (policy.security4PathContact) {
    const hit = security4Hits([...f.files]);
    if (hit.length) return `security-4 ${hit.slice(0, 3).join(', ')}`;
  }
  const s = f.pregateSecurity;
  if (s === 'unreadable') return 'pregate receipt security block unreadable (fail closed)';
  if (s && policy.requireStatuses.includes(s.status) && s.candidates >= policy.minCandidates) return `pregate security=${s.status} (${s.candidates} candidates)`;
  return null;
}

/** Pure admission decision (order: held → waiver → FAIL → not required → clear → wait). LAND-SMART-RECEIPT-PATCHID: «this head»
 *  means every head with the same PR-own diff identity (`carries`) — a waiver, a FAIL and a clear all carry across a main merge,
 *  symmetrically; only a real own-diff change starts the head over. */
export function reviewAdmission(f: ReviewHoldFacts, policy: ReviewHoldPolicy): ReviewAdmission {
  const mark = heldMark(f, policy);
  if (mark) return { admit: false, cls: 'held', why: `held (${mark}) — explicit hold, never auto-readied or landed; remove the mark to release` };
  if (f.landHold) return { admit: false, cls: 'held', why: `held (land hold: ${f.landHold})` };
  const need = reviewRequired(f, policy);
  const memo = new Map<string, IdentityMatch>();
  const ident = (kind: ReceiptKind, h: string): IdentityMatch => {
    if (h === f.head) return { same: true, via: 'same-head', patchId: '' };
    const k = `${kind}\0${h}`;
    if (!memo.has(k)) { let m: IdentityMatch; try { m = f.carries(kind, h); } catch (e) { m = { same: false, unmeasured: true, reason: String(e).slice(0, 80) }; } memo.set(k, m); }
    return memo.get(k)!;
  };
  const carriedOf = (kind: ReceiptKind, h: string): CarriedReceipt | undefined => {
    if (h === f.head) return undefined;
    const m = ident(kind, h);
    return m.same ? { kind, fromHead: h, patchId: m.patchId, via: m.via } : undefined;
  };
  const on = (h: string) => (h === f.head ? 'this head' : `${h.slice(0, 12)} (same PR-own diff)`);
  // A FAIL on this head (or an equal-identity head) blocks it whether or not the receipt asked for a review.
  const verdict = (r: ReviewRecord) => r.verdict.toLowerCase();
  const isFail = (r: ReviewRecord) => policy.failVerdicts.includes(verdict(r));
  const mine = f.reviews.filter(r => r.head === f.head || ident(isFail(r) ? 'review-fail' : 'review-clear', r.head).same);
  const fails = mine.filter(isFail);
  const newestFailMs = fails.length ? Math.max(...fails.map(r => Date.parse(r.at)).filter(Number.isFinite)) : -Infinity;
  // A delegated waiver answers only the FAILs strictly before it: a FAIL reviewed after it — or at the very same millisecond, where
  // the order is unknowable — blocks again (a new security finding is never covered by an older auto-waiver · ties void).
  const delegated = (w: ReviewWaiver) => !!policy.delegatedActorPrefix && w.by.toUpperCase().startsWith(policy.delegatedActorPrefix);
  const unreadableFailAt = fails.some(r => !Number.isFinite(Date.parse(r.at)));
  // Waiver: this head first, then the newest waiver of an equal-identity head.
  const waivers = f.waivers.filter(w => w.pr === f.pr && isWaiverActor(w.by, policy, w.at)
    && (!delegated(w) || (!unreadableFailAt && Date.parse(w.at) > newestFailMs)));
  const waiver = waivers.find(w => w.head === f.head) ?? [...waivers].reverse().find(w => !policy.headExactVia.includes(w.via ?? '') && ident('waiver', w.head).same);
  if (waiver) return { admit: true, via: 'waiver', why: `${need ?? 'review'} · waived by ${waiver.by} on ${on(waiver.head)}: ${waiver.reason}`.slice(0, 240), ...(carriedOf('waiver', waiver.head) ? { carried: carriedOf('waiver', waiver.head)! } : {}) };
  const latest = mine.at(-1);
  if (fails.length && (policy.failBlocksHead || (latest && isFail(latest)))) {
    const f0 = fails.at(-1)!; // the newest FAIL of this identity, whichever head it was measured on
    const c = carriedOf('review-fail', f0.head);
    return { admit: false, cls: 'review-fail', why: `review ${f0.verdict} by ${f0.reviewer} on ${on(f0.head)} — blocks until a new PR-own diff clears (or a CROWN/OP waiver)${need ? ` · ${need}` : ''}`.slice(0, 240), ...(c ? { carried: c } : {}) };
  }
  if (!need) return { admit: true, via: 'not-required', why: 'review not required' };
  // An unreadable receipt security block is not cleared by a review either: re-run pregate (or a CROWN/OP waiver above).
  if (f.pregateSecurity === 'unreadable') return { admit: false, cls: 'review-required', why: `${need} — re-run pregate on this head` };
  const clears = mine.filter(r => policy.clearVerdicts.includes(verdict(r)));
  const clear = [...clears].reverse().find(r => r.head === f.head) ?? clears.at(-1);
  if (clear) {
    const c = carriedOf('review-clear', clear.head);
    return c
      ? { admit: true, via: 'carried', why: `${need} · review ${clear.verdict} by ${clear.reviewer} on ${clear.head.slice(0, 12)} carried (PR-own diff unchanged · ${c.via})`, carried: c }
      : { admit: true, via: 'clear', why: `${need} · review ${clear.verdict} by ${clear.reviewer} on this head` };
  }
  return { admit: false, cls: 'review-required', why: `${need} · no clearing review on this PR-own diff — \`elanous self review ${f.pr}\`` };
}

// ── live readers ───────────────────────────────────────────────────────────────────────────────────────────────────────────

type Accept = (r: { respondedModel?: unknown; model?: unknown }) => boolean;

function legacyReviewAt(row: Record<string, unknown>, fd: number): string {
  for (const value of [row.at, row.reviewedAt]) {
    if (typeof value === 'string' && Number.isFinite(Date.parse(value))) return value;
    if (typeof value === 'number') {
      const date = new Date(value);
      if (Number.isFinite(date.getTime())) return date.toISOString();
    }
  }
  // Use metadata from the same open file so a replacement cannot lend its time to this verdict.
  try { return fstatSync(fd).mtime.toISOString(); } catch { return ''; }
}

/** Review rows of the review ledger (`<configRoot>/stage-ledger/review.jsonl`) ⊕ legacy `<configRoot>/review-results/pr-N-*.json`,
 *  by PR — every completed result, oldest first. Cached on the files' size ⊕ mtime. */
export function createReviewIndex(configRoot: string, accept: Accept): (pr: number) => ReviewRecord[] {
  const ledger = join(configRoot, 'stage-ledger', 'review.jsonl');
  const legacyDir = join(configRoot, 'review-results');
  let cache: { key: string; byPr: Map<number, ReviewRecord[]> } | null = null;
  const build = (): Map<number, ReviewRecord[]> => {
    const key = existsSync(ledger) ? (() => { const s = statSync(ledger); return `${s.size}:${s.mtimeMs}`; })() : 'none';
    if (cache && cache.key === key) return cache.byPr;
    const byPr = new Map<number, ReviewRecord[]>();
    if (existsSync(ledger)) {
      for (const line of readFileSync(ledger, 'utf8').split('\n')) {
        if (!line.trim()) continue;
        let row: Record<string, unknown>;
        try { row = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
        if (row.phase !== 'result' || !isObj(row.meta)) continue;
        const m = row.meta;
        if (m.reviewed !== true || m.failed === true || typeof m.verdict !== 'string' || typeof m.pr !== 'number' || typeof m.head !== 'string') continue;
        if (!accept({ respondedModel: m.model, model: m.reviewer })) continue;
        // Same rule as readLandReview: a FAIL the triage cleared (no security finding · no mustFix · disposition clear) reads WARN.
        const must = Array.isArray(m.must) ? m.must.length : 0;
        const sec = Array.isArray(m.securityFindings) ? m.securityFindings.length : 0;
        const verdict = m.disposition === 'clear' && !must && !sec ? 'warn' : m.verdict;
        const list = byPr.get(m.pr) ?? [];
        list.push({ head: m.head, verdict, reviewer: String(m.reviewer ?? m.model ?? '?'), at: String(row.at ?? '') });
        byPr.set(m.pr, list);
      }
    }
    cache = { key, byPr };
    return byPr;
  };
  // Legacy file names by PR (the dir holds tens of thousands of files — listed once per dir mtime, never per PR).
  let legacy: { mtimeMs: number; byPr: Map<number, string[]> } | null = null;
  const legacyNames = (pr: number): string[] => {
    try {
      const m = statSync(legacyDir).mtimeMs;
      if (!legacy || legacy.mtimeMs !== m) {
        const byPr = new Map<number, string[]>();
        for (const name of readdirSync(legacyDir)) {
          const hit = /^pr-(\d+)-[0-9a-f]+\.json$/.exec(name);
          if (!hit) continue;
          const n = Number(hit[1]);
          byPr.set(n, [...(byPr.get(n) ?? []), name]);
        }
        legacy = { mtimeMs: m, byPr };
      }
      return legacy.byPr.get(pr) ?? [];
    } catch { return []; }
  };
  return (pr: number) => {
    const rows = [...(build().get(pr) ?? [])];
    // Legacy projection files (one per head · may carry a review the ledger does not).
    try {
      for (const name of legacyNames(pr)) {
        try {
          const fd = openSync(join(legacyDir, name), 'r');
          try {
            const j: unknown = JSON.parse(readFileSync(fd, 'utf8'));
            if (!isObj(j) || j.reviewed !== true || j.invalid === true || typeof j.verdict !== 'string' || typeof j.headCommit !== 'string') continue;
            if (!accept({ respondedModel: j.respondedModel, model: j.model })) continue;
            // Keep legacy verdicts even when a ledger row exists for the head: they may be different reviews.
            rows.unshift({ head: j.headCommit, verdict: j.verdict, reviewer: String(j.model ?? '?'), at: legacyReviewAt(j, fd) });
          } finally { closeSync(fd); }
        } catch { continue; }
      }
    } catch { /* no legacy dir */ }
    return rows;
  };
}

/** Waiver rows of one PR from `<stateRoot>/<policy.waiver.ledger>`. */
export function readReviewWaivers(stateRoot: string, policy: ReviewHoldPolicy, pr: number): ReviewWaiver[] {
  const p = join(stateRoot, policy.waiverLedger);
  if (!existsSync(p)) return [];
  return readFileSync(p, 'utf8').split('\n').flatMap((l) => {
    try {
      const j = JSON.parse(l) as Record<string, unknown>;
      return j.pr === pr && typeof j.head === 'string' && typeof j.by === 'string'
        ? [{ pr, head: j.head, by: j.by, reason: String(j.reason ?? ''), at: String(j.at ?? ''), ...(typeof j.via === 'string' ? { via: j.via } : {}), ...(typeof j.ref === 'string' ? { ref: j.ref } : {}),
          ...(j.reasonSource === 'ai' || j.reasonSource === 'custom' || j.reasonSource === 'template' ? { reasonSource: j.reasonSource } : {}),
          ...(typeof j.aiDraft === 'string' ? { aiDraft: j.aiDraft } : {}) }] : [];
    } catch { return []; }
  });
}

/** Append one waiver row (CROWN / OP only — the policy's actors). Full 40-hex head required: a waiver is for exactly one head. */
export function writeReviewWaiver(stateRoot: string, policy: ReviewHoldPolicy, w: Omit<ReviewWaiver, 'at'>, now = new Date()): ReviewWaiver {
  if (!isWaiverActor(w.by, policy, now.toISOString())) throw new Error(`review waiver: ${w.by} is not a waiver actor (${policy.waiverActors.join(', ')})`);
  if (!/^[0-9a-f]{40}$/.test(w.head)) throw new Error('review waiver: --head must be the full 40-hex head sha');
  if (!w.reason.trim()) throw new Error('review waiver: --reason required');
  const row: ReviewWaiver = { ...w, by: w.by.toUpperCase(), at: now.toISOString() };
  const p = join(stateRoot, policy.waiverLedger);
  mkdirSync(dirname(p), { recursive: true });
  appendFileSync(p, JSON.stringify(row) + '\n');
  return row;
}

/** The pregate receipt's security block (`<receiptDir>/receipt.json` `.security`) — null when unreadable. */
export function readPregateSecurity(receiptDir: string): PregateSecurity {
  try {
    const j = JSON.parse(readFileSync(join(receiptDir, 'receipt.json'), 'utf8')) as Record<string, unknown>;
    const s = j.security;
    // A missing or malformed candidates list is unreadable, never «0 candidates».
    if (!isObj(s) || typeof s.status !== 'string' || !Array.isArray(s.candidates)) return 'unreadable';
    return { status: s.status, candidates: s.candidates.length };
  } catch { return 'unreadable'; }
}

/** A short fingerprint of everything the admission reads besides the receipt (incremental decide cache key). */
export function reviewHoldFingerprint(f: Pick<ReviewHoldFacts, 'title' | 'labels' | 'reviews' | 'waivers'>, policy: ReviewHoldPolicy): string {
  return `rh:${JSON.stringify([heldMark(f, policy),
    f.reviews.map(r => [r.head, r.verdict, r.at]),
    f.waivers.map(w => [w.head, w.by, w.via, w.at])])}`;
}

/** The live gate both writers share (land graph tick · land train intake/review): ledgers read through cached indexes. */
export interface LiveReviewHold {
  admission(pr: { readonly number: number; readonly head: string; readonly title: string; readonly labels?: readonly string[]; readonly files: readonly string[] },
    receiptDir: string | null, landHold: string | null): ReviewAdmission;
  fp(pr: { readonly number: number; readonly title: string; readonly labels?: readonly string[] }): string;
}
export function createLiveReviewHold(o: {
  readonly stateRoot: string; readonly configRoot: string; readonly accept: Accept;
  readonly carries: (kind: ReceiptKind, oldHead: string, head: string, pr: number) => IdentityMatch; readonly policy?: () => ReviewHoldPolicy;
  /** `receipt.carried` sink (called on every admission resting on an older head's receipt · dedupe in the sink). */
  readonly onCarried?: (pr: number, head: string, c: CarriedReceipt) => void;
}): LiveReviewHold {
  const reviews = createReviewIndex(o.configRoot, o.accept);
  const pol = o.policy ?? (() => loadReviewHoldPolicy());
  return {
    admission(pr, receiptDir, landHold) {
      const policy = pol();
      const a = reviewAdmission({
        pr: pr.number, head: pr.head, title: pr.title, labels: pr.labels ?? [], files: pr.files, landHold,
        // No receipt named = unreadable (fail closed): the land graph waits on the receipt before it reads this anyway.
        pregateSecurity: receiptDir ? readPregateSecurity(receiptDir) : 'unreadable',
        reviews: reviews(pr.number), waivers: readReviewWaivers(o.stateRoot, policy, pr.number),
        carries: (kind, old) => o.carries(kind, old, pr.head, pr.number),
      }, policy);
      if (a.carried) try { o.onCarried?.(pr.number, pr.head, a.carried); } catch { /* observation only */ }
      return a;
    },
    fp(pr) {
      const policy = pol();
      return reviewHoldFingerprint({ title: pr.title, labels: pr.labels ?? [], reviews: reviews(pr.number), waivers: readReviewWaivers(o.stateRoot, policy, pr.number) }, policy);
    },
  };
}
