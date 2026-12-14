// SEC4-POST-LAND-A — the time-boxed security review switch for shared admission and land graph decide().
//
// S: the land graph waited every security-4 path PR for a reviewer PASS/WARN (`wait review-required · terra none`); with the HQ
//    on a cloud host the reviewers are scarce and those PRs parked for hours.
// C: «review before land» had no declared, time-boxed «review after land» period.
// A: graphs/policies/security-review.yaml is the one switch (mode · while · until · receipt_line · post_land_review). This file is
//    its one reader: the pure state (advisory | blocking + why) the land graph's decide() reads, and the live resolver
//    (resource facts → is the HQ host a paid cloud host).
// SECURITY-PRE-LAND-GATE-REMOVE (0.4.13 P0 · 대표 12-07 21:5x «보안 4종 리뷰 = 사전 관문 아님 · 전부 사후» · 12-13 08:0x «왜 그런 구조가
//    아닌지 근본 수리»): the switch above was built as a time-boxed advisory period whose default was blocking — a missing / unparsable
//    file or a passed `until` put every security-4 PR back before a pre-land review. `mode: post-land` is now the STANDING rule: no
//    `until`, no `while`, and the code default (missing · empty · malformed file) is post-land too. Pre-land security review comes back
//    only from an explicit `mode: blocking` (a 대표 decision). Legacy `mode: advisory` keeps its time box.
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { resourceFacts, type ResourceFacts } from '../kit/resource-facts/index.js';

export const SECURITY_REVIEW_POLICY_FILE = resolve(import.meta.dir, '../../graphs/policies/security-review.yaml');

export type SecurityReviewMode = 'blocking' | 'advisory';
export type SecurityReviewWhile = 'hq-temporary' | 'always';

export interface SecurityReviewPolicy {
  readonly mode: SecurityReviewMode;
  readonly while: SecurityReviewWhile;
  /** ISO end of a legacy advisory period · null = none (post-land is standing · a lapsed legacy period falls back to post-land). */
  readonly until: string | null;
  readonly receiptLine: string;
  readonly postLand: { readonly scope: string; readonly readbackMaxH: number | null; readonly cc: string | null };
  /** Why the file was not read as written (malformed parts → the standing post-land default) · null = read as written. */
  readonly invalid: string | null;
  /** SECURITY-PRE-LAND-GATE-REMOVE: true = the standing post-land rule (no time box · no HQ condition). */
  readonly standing?: boolean;
}

/** The receipt line of the standing default (the shipped file's line — post-land readback matches lands by it). */
export const DEFAULT_SECURITY_RECEIPT_LINE = 'security-review: skipped (temp-HQ policy)';

/** What decide() needs: advisory (skip the review WAIT · land with `receiptLine`) or blocking (the standing rule). */
export interface SecurityReviewState {
  readonly advisory: boolean;
  readonly why: string;
  readonly receiptLine: string;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : v instanceof Date ? v.toISOString() : null);

/** SECURITY-PRE-LAND-GATE-REMOVE: what an unreadable / malformed file means — the standing post-land rule (never blocking). */
const standingPolicy = (invalid: string | null, receiptLine = DEFAULT_SECURITY_RECEIPT_LINE,
  postLand: SecurityReviewPolicy['postLand'] = { scope: 'security-4', readbackMaxH: 48, cc: 'OP' }): SecurityReviewPolicy => ({
  mode: 'advisory', while: 'always', until: null, receiptLine: receiptLine || DEFAULT_SECURITY_RECEIPT_LINE, postLand, invalid, standing: true,
});

/** Pure: the YAML text → the policy. Missing / malformed → the standing post-land rule with the reason in `invalid`. */
export function parseSecurityReviewPolicy(text: string | null): SecurityReviewPolicy {
  if (!text || !text.trim()) return standingPolicy('policy file missing or empty');
  let raw: Record<string, unknown>;
  try {
    const p = parse(text) as unknown;
    if (!p || typeof p !== 'object' || Array.isArray(p)) return standingPolicy('policy is not a mapping');
    raw = p as Record<string, unknown>;
  } catch (e) { return standingPolicy(`policy unparsable: ${e instanceof Error ? e.message : String(e)}`.slice(0, 160)); }
  const receiptLine = str(raw.receipt_line) ?? '';
  const plRaw = raw.post_land_review && typeof raw.post_land_review === 'object' ? raw.post_land_review as Record<string, unknown> : {};
  const plH = typeof plRaw.readback_max_h === 'number' && Number.isFinite(plRaw.readback_max_h) && plRaw.readback_max_h > 0 ? plRaw.readback_max_h : null;
  const plOf = { scope: str(plRaw.scope) ?? 'security-4', readbackMaxH: plH, cc: str(plRaw.cc) };
  // A malformed file falls back to the standing rule WITH the standing post-land defaults (48 h readback · cc OP) — never nulls.
  const plStanding = { scope: plOf.scope, readbackMaxH: plH ?? 48, cc: plOf.cc ?? 'OP' };
  // The standing rule: `post-land` (and anything unknown) never times out and never waits on the HQ host. A missing / partial
  // post_land_review block keeps the standing defaults (48 h readback · cc OP) and names itself in `invalid`.
  if (raw.mode === 'post-land') {
    const missing = [plH === null ? 'readback_max_h' : '', plOf.cc === null ? 'cc' : ''].filter(Boolean);
    return standingPolicy(missing.length ? `post_land_review ${missing.join('·')} missing — standing defaults` : null, receiptLine,
      { scope: plOf.scope, readbackMaxH: plH ?? 48, cc: plOf.cc ?? 'OP' });
  }
  const mode = raw.mode === 'advisory' ? 'advisory' : raw.mode === 'blocking' ? 'blocking' : null;
  if (!mode) return standingPolicy(`mode ${JSON.stringify(raw.mode)} is not blocking|advisory|post-land`, receiptLine, plStanding);
  const whileV = raw.while === 'always' ? 'always' : raw.while === 'hq-temporary' || raw.while === undefined ? 'hq-temporary' : null;
  if (!whileV) return standingPolicy(`while ${JSON.stringify(raw.while)} is not hq-temporary|always`, receiptLine, plStanding);
  const pl = raw.post_land_review && typeof raw.post_land_review === 'object' ? raw.post_land_review as Record<string, unknown> : {};
  const h = typeof pl.readback_max_h === 'number' && pl.readback_max_h > 0 ? pl.readback_max_h : null;
  const policy: SecurityReviewPolicy = {
    mode, while: whileV, until: str(raw.until), receiptLine,
    postLand: { scope: str(pl.scope) ?? 'security-4', readbackMaxH: h, cc: str(pl.cc) },
    invalid: null,
  };
  if (mode === 'advisory' && !receiptLine) return standingPolicy('advisory needs a receipt_line', receiptLine, plStanding);
  return policy;
}

/** Pure: the policy ⊕ now ⊕ «is the HQ temporary» (null = unknown) → advisory | blocking with the reason. */
export function securityReviewState(p: SecurityReviewPolicy, ctx: { now: Date; hqTemporary: boolean | null }): SecurityReviewState {
  const block = (why: string): SecurityReviewState => ({ advisory: false, why, receiptLine: p.receiptLine });
  // SECURITY-PRE-LAND-GATE-REMOVE: the standing post-land rule — no date, no HQ condition (a malformed file names itself in `why`).
  if (p.standing) return { advisory: true, why: `security-review post-land (standing · CEO 12-07)${p.invalid ? ` · policy ${p.invalid}` : ''}`, receiptLine: p.receiptLine };
  if (p.invalid) return block(`security-review blocking (${p.invalid})`);
  if (p.mode !== 'advisory') return block('security-review blocking (mode blocking)');
  // SECURITY-PRE-LAND-GATE-REMOVE: only an explicit `mode: blocking` restores the pre-land review — a legacy advisory file whose date
  // passed or whose HQ condition fails falls back to the standing post-land rule (it said so in `why`), never to blocking.
  const standing = (why: string): SecurityReviewState => ({ advisory: true, why: `security-review post-land (standing · CEO 12-07 · ${why})`, receiptLine: p.receiptLine });
  const end = p.until ? Date.parse(p.until) : NaN;
  if (!Number.isFinite(end)) return standing('advisory without a valid until');
  if (ctx.now.getTime() >= end) return standing(`advisory period ended ${p.until}`);
  if (p.while === 'hq-temporary' && ctx.hqTemporary !== true) {
    return standing(`HQ ${ctx.hqTemporary === false ? 'is not a temporary cloud HQ' : 'host unknown'}`);
  }
  return { advisory: true, why: `security-review advisory until ${p.until}${p.while === 'hq-temporary' ? ' · temp HQ' : ''}`, receiptLine: p.receiptLine };
}

/** Pure: the HQ is «temporary» when an HQ host of the resource facts is a paid (cloud) host · no HQ host → unknown (null). */
export function hqIsTemporary(facts: Pick<ResourceFacts, 'hosts'>): boolean | null {
  const hq = facts.hosts.filter(h => h.hq);
  if (!hq.length) return null;
  return hq.some(h => h.paid);
}

/** Live: the policy file (unreadable → the standing post-land rule). */
export function loadSecurityReviewPolicy(path = SECURITY_REVIEW_POLICY_FILE): SecurityReviewPolicy {
  let text: string | null = null;
  try { text = existsSync(path) ? readFileSync(path, 'utf8') : null; } catch { text = null; }
  return parseSecurityReviewPolicy(text);
}

/** Live: the state for this tick (legacy advisory + hq-temporary: resource facts unreadable → HQ unknown → the standing post-land rule). */
export function liveSecurityReviewState(now: Date, policy: SecurityReviewPolicy = loadSecurityReviewPolicy()): SecurityReviewState {
  let hqTemporary: boolean | null = null;
  if (policy.mode === 'advisory' && policy.while === 'hq-temporary') {
    try { hqTemporary = hqIsTemporary(resourceFacts()); } catch { hqTemporary = null; }
  }
  return securityReviewState(policy, { now, hqTemporary });
}

/** A land's why / landed row carries the skip line → its post-land review is owed. */
export const skippedReview = (why: string | undefined, receiptLine: string): boolean => !!receiptLine && !!why && why.includes(receiptLine);
