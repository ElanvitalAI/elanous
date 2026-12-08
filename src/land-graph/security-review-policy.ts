// SEC4-POST-LAND-A — the time-boxed security review switch for shared admission and land graph decide().
//
// S: the land graph waited every security-4 path PR for a reviewer PASS/WARN (`wait review-required · terra none`); with the HQ
//    on a cloud host the reviewers are scarce and those PRs parked for hours.
// C: «review before land» had no declared, time-boxed «review after land» period.
// A: graphs/policies/security-review.yaml is the one switch (mode · while · until · receipt_line · post_land_review). This file is
//    its one reader: the pure state (advisory | blocking + why) the land graph's decide() reads, and the live resolver
//    (resource facts → is the HQ host a paid cloud host). Anything unreadable, unparsable or past its date → blocking (fail-closed).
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
  /** ISO end of the advisory period · null = none declared (→ blocking). */
  readonly until: string | null;
  readonly receiptLine: string;
  readonly postLand: { readonly scope: string; readonly readbackMaxH: number | null; readonly cc: string | null };
  /** Why the file was read as blocking (malformed parts) · null = read as written. */
  readonly invalid: string | null;
}

/** What decide() needs: advisory (skip the review WAIT · land with `receiptLine`) or blocking (the standing rule). */
export interface SecurityReviewState {
  readonly advisory: boolean;
  readonly why: string;
  readonly receiptLine: string;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : v instanceof Date ? v.toISOString() : null);

const blockingPolicy = (invalid: string, receiptLine = ''): SecurityReviewPolicy => ({
  mode: 'blocking', while: 'hq-temporary', until: null, receiptLine, postLand: { scope: 'security-4', readbackMaxH: null, cc: null }, invalid,
});

/** Pure: the YAML text → the policy. Missing / malformed → blocking with the reason in `invalid`. */
export function parseSecurityReviewPolicy(text: string | null): SecurityReviewPolicy {
  if (!text || !text.trim()) return blockingPolicy('policy file missing or empty');
  let raw: Record<string, unknown>;
  try {
    const p = parse(text) as unknown;
    if (!p || typeof p !== 'object' || Array.isArray(p)) return blockingPolicy('policy is not a mapping');
    raw = p as Record<string, unknown>;
  } catch (e) { return blockingPolicy(`policy unparsable: ${e instanceof Error ? e.message : String(e)}`.slice(0, 160)); }
  const receiptLine = str(raw.receipt_line) ?? '';
  const mode = (raw.mode === 'advisory' || raw.mode === 'post-land') ? 'advisory' : raw.mode === 'blocking' ? 'blocking' : null;
  if (!mode) return blockingPolicy(`mode ${JSON.stringify(raw.mode)} is not blocking|advisory|post-land`, receiptLine);
  const whileV = raw.while === 'always' ? 'always' : raw.while === 'hq-temporary' || raw.while === undefined ? 'hq-temporary' : null;
  if (!whileV) return blockingPolicy(`while ${JSON.stringify(raw.while)} is not hq-temporary|always`, receiptLine);
  const pl = raw.post_land_review && typeof raw.post_land_review === 'object' ? raw.post_land_review as Record<string, unknown> : {};
  const h = typeof pl.readback_max_h === 'number' && pl.readback_max_h > 0 ? pl.readback_max_h : null;
  const policy: SecurityReviewPolicy = {
    mode, while: whileV, until: str(raw.until), receiptLine,
    postLand: { scope: str(pl.scope) ?? 'security-4', readbackMaxH: h, cc: str(pl.cc) },
    invalid: null,
  };
  if (mode === 'advisory' && !receiptLine) return { ...policy, mode: 'blocking', invalid: 'advisory needs a receipt_line' };
  return policy;
}

/** Pure: the policy ⊕ now ⊕ «is the HQ temporary» (null = unknown) → advisory | blocking with the reason. */
export function securityReviewState(p: SecurityReviewPolicy, ctx: { now: Date; hqTemporary: boolean | null }): SecurityReviewState {
  const block = (why: string): SecurityReviewState => ({ advisory: false, why, receiptLine: p.receiptLine });
  if (p.invalid) return block(`security-review blocking (${p.invalid})`);
  if (p.mode !== 'advisory') return block('security-review blocking (mode blocking)');
  const end = p.until ? Date.parse(p.until) : NaN;
  if (!Number.isFinite(end)) return block('security-review blocking (advisory without a valid until)');
  if (ctx.now.getTime() >= end) return block(`security-review blocking (advisory period ended ${p.until})`);
  if (p.while === 'hq-temporary' && ctx.hqTemporary !== true) {
    return block(`security-review blocking (HQ ${ctx.hqTemporary === false ? 'is not a temporary cloud HQ' : 'host unknown'})`);
  }
  return { advisory: true, why: `security-review advisory until ${p.until}${p.while === 'hq-temporary' ? ' · temp HQ' : ''}`, receiptLine: p.receiptLine };
}

/** Pure: the HQ is «temporary» when an HQ host of the resource facts is a paid (cloud) host · no HQ host → unknown (null). */
export function hqIsTemporary(facts: Pick<ResourceFacts, 'hosts'>): boolean | null {
  const hq = facts.hosts.filter(h => h.hq);
  if (!hq.length) return null;
  return hq.some(h => h.paid);
}

/** Live: the policy file (unreadable → blocking). */
export function loadSecurityReviewPolicy(path = SECURITY_REVIEW_POLICY_FILE): SecurityReviewPolicy {
  let text: string | null = null;
  try { text = existsSync(path) ? readFileSync(path, 'utf8') : null; } catch { text = null; }
  return parseSecurityReviewPolicy(text);
}

/** Live: the state for this tick (resource facts unreadable → HQ unknown → blocking under hq-temporary). */
export function liveSecurityReviewState(now: Date, policy: SecurityReviewPolicy = loadSecurityReviewPolicy()): SecurityReviewState {
  let hqTemporary: boolean | null = null;
  if (policy.mode === 'advisory' && policy.while === 'hq-temporary') {
    try { hqTemporary = hqIsTemporary(resourceFacts()); } catch { hqTemporary = null; }
  }
  return securityReviewState(policy, { now, hqTemporary });
}

/** A land's why / landed row carries the skip line → its post-land review is owed. */
export const skippedReview = (why: string | undefined, receiptLine: string): boolean => !!receiptLine && !!why && why.includes(receiptLine);
