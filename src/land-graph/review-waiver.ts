// LAND-REVIEW-WAIVER-DELEGATION (0.4.6 P0 · 대표 12-05 15:31 KST «위임도 자동승인으로 되게끔 하고 필요시 텔레그램으로 대표 결정
// 플랫폼에서 YES, NO 버튼으로 서명이 되게끔» · 15:52 «리뷰 웨이버는 이유도 넣어야 · 텔레그램 HITL 인터페이스도 보강») — the
// handlers of graphs/land/review-waiver.yaml and its run entry. Policy = graphs/policies/review-waiver-delegation.yaml (this file
// holds no numbers, names, labels or dates of its own).
//
// S: a review FAIL blocks its head until a waiver row exists (#42837); the only waiver door took a person's terminal, so every
//    over-strict review cost 대표 one manual command.
// C: 대표's standing delegation (12-05 11:43 «과한 지적은 알아서 진행») covers non-security residual findings; security-4 binds.
//    Every waiver needs a reason (15:52).
// A: judgeWaiver() — pure: delegation active ⊕ pregate GREEN on this PR-own diff ⊕ no security-4 finding (the existing review
//    classifier: readTerraReview securityFindings) ⊕ a rationale comment ⊕ the reviewed diff is this diff → auto-waive as
//    `DELEGATION:<id>` with a composed reason (rationale link ⊕ each finding with OP's class ⊕ the delegation id) → audit row ⊕
//    PR comment ⊕ daily digest. Confirmed security findings → one v2 decision card (decision ledger → Telegram: 3-line summary · findings with
//    their class · links · YES / NO with reason chips · 🔍 자세히 · ⏸ 나중에 · private owner chat · one-time nonce). The answer
//    is read back on a later tick: YES = a CROWN waiver for exactly the card's head (still the open PR's head), NO = back to the
//    owner — both only from 대표's own Telegram id and only with a reason · a head change voids the card («head 바뀜 · 무효»).
// 세 얼굴: 관측 = audit ledger rows ⊕ debug `land.review-waiver` ⊕ the card's status lines · 판단 근거 = the YAML ⊕ review ledger ⊕
//          pregate receipt ⊕ PR comments · 수복과 인계 = auto-waiver → the train boards it · card → 대표 · NO → the owner.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import type { InProcessHandler, InProcessHandlerResult } from '../graph-runner/in-process-registry.js';
import type { DecisionEntry, RaiseInput } from '../decisions/decision-types.js';
import { CARD_BATCH_REF_PREFIX, CARD_DETAIL_MARKER, CARD_V2_REF, CROWN_SIGN_PRIVATE_REF } from '../decisions/decision-cards.js';
import { appendLedger, readLedger, type PrInfo } from './land-graph.js';
import { loadReviewHoldPolicy, writeReviewWaiver, type ReviewAdmission, type ReviewHoldPolicy } from './review-hold.js';

export const REVIEW_WAIVER_POLICY_FILE = resolve(import.meta.dir, '../../graphs/policies/review-waiver-delegation.yaml');
export const REVIEW_WAIVER_GRAPH = resolve(import.meta.dir, '../../graphs/land/review-waiver.yaml');
/** Card source ref: one card per PR ⊕ head ⊕ generation (a new FAIL can advance the generation). */
export const REVIEW_WAIVER_REF_PREFIX = 'review-waiver-v1:';
/** Card ref naming the head the FAIL was measured on when it is an earlier head of the same PR-own diff. */
export const FAIL_HEAD_REF_PREFIX = 'review-fail-head:';
/** Card ref naming the FAIL it answers (its review time) — a newer FAIL on the same diff voids the answer and is judged again. */
export const FAIL_AT_REF_PREFIX = 'review-fail-at:';
/** FAIL time of a card raised on an unreadable review: its answer counts only while the review is still unreadable. */
export const FAIL_AT_UNKNOWN = 'unknown';
/** Card ref: the card's default reason is the template (the AI failed) — a one-tap answer with it records `template`, not `ai`. */
export const REASON_TEMPLATE_REF = 'reason-source:template';
export const reviewWaiverRef = (pr: number, head: string, gen = 0): string => `${REVIEW_WAIVER_REF_PREFIX}${pr}:${head}${gen ? `:${gen}` : ''}`;
export function parseReviewWaiverRef(refs: readonly string[] | undefined): { pr: number; head: string; gen: number } | null {
  for (const r of refs ?? []) {
    const m = /^review-waiver-v1:(\d+):([0-9a-f]{40})(?::(\d+))?$/.exec(r);
    if (m) return { pr: Number(m[1]), head: m[2]!, gen: m[3] ? Number(m[3]) : 0 };
  }
  return null;
}

// ── policy ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface Delegation {
  readonly id: string; readonly grantedBy: string; readonly grantedAt: string; readonly directive: string; readonly approval: string;
  readonly expiresAt: string; readonly functionalMustFix: boolean; readonly security4PathContact: boolean;
}
export interface ReviewWaiverPolicy {
  readonly delegations: readonly Delegation[];
  readonly pregateStatus: readonly string[];
  readonly pregateCarriedOk: boolean;
  readonly rationaleMarkers: readonly string[];
  readonly rationaleAfterReview: boolean;
  readonly rationaleGraceMin: number;
  readonly rationaleMinChars: number;
  /** GitHub logins whose rationale comment counts (OP · owner accounts) — a marker comment from anyone else never enables a waiver. */
  readonly rationaleAuthors: readonly string[];
  /** The AI reason (graphs/land/review-waiver-reason.yaml): brain grade or route (role-llm agentVoiceLlm) · hard timeout · length cap. */
  readonly ai: { readonly brain: string; readonly timeoutMs: number; readonly reasonChars: number };
  /** Finding classes OP writes in the rationale comment (`[<id>]` per line, in finding order) → their Korean label. */
  readonly classes: Readonly<Record<string, string>>;
  readonly unclassifiedLabel: string;
  /** Finding classes eligible for a crown decision. */
  readonly crownEscalationClasses: readonly 'security'[];
  readonly card: {
    readonly raisedBy: string; readonly tier: string; readonly voidOnHeadChange: boolean;
    readonly voidReason: string; readonly crownVia: readonly string[]; readonly maxFindings: number; readonly findingLines: number;
    readonly lineChars: number; readonly rationaleChars: number; readonly yesReasons: readonly string[]; readonly noReasons: readonly string[];
    readonly batchGroup: string;
    /** Decision kind ref (`kind:<kind>` · `eln decisions list --kind <kind>`). */
    readonly kind: string;
  };
  readonly auditLedger: string;
  readonly statePath: string;
  readonly digest: { readonly hourKst: number; readonly kind: string; readonly sendWhenEmpty: boolean };
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const fail = (m: string): never => { throw new Error(`review-waiver-delegation policy: ${m}`); };
const sect = (o: Record<string, unknown>, k: string): Record<string, unknown> => (isObj(o[k]) ? o[k] as Record<string, unknown> : fail(`${k} section missing`));
const str = (o: Record<string, unknown>, k: string, w: string): string => (typeof o[k] === 'string' && (o[k] as string).trim() ? (o[k] as string).trim() : fail(`${w}${k} must be a non-empty string`));
const bool = (o: Record<string, unknown>, k: string, w: string): boolean => (typeof o[k] === 'boolean' ? o[k] as boolean : fail(`${w}${k} must be true/false`));
const int = (o: Record<string, unknown>, k: string, w: string, min = 0): number => (typeof o[k] === 'number' && Number.isInteger(o[k]) && (o[k] as number) >= min ? o[k] as number : fail(`${w}${k} must be an integer ≥ ${min}`));
const strs = (o: Record<string, unknown>, k: string, w: string): string[] => {
  const v = o[k];
  if (!Array.isArray(v) || !v.length || v.some(x => typeof x !== 'string' || !x.trim())) fail(`${w}${k} must be a non-empty list of strings`);
  return v as string[];
};
const time = (o: Record<string, unknown>, k: string, w: string): string => {
  const s = str(o, k, w);
  if (!Number.isFinite(Date.parse(s))) fail(`${w}${k} is not an ISO time`);
  return s;
};

/** Parse the YAML text — every key is required (a missing knob is an error, never a silent default). */
export function parseReviewWaiverPolicy(text: string): ReviewWaiverPolicy {
  const p = parse(text) as unknown;
  if (!isObj(p)) fail('not a mapping');
  const root = p as Record<string, unknown>;
  if (!Array.isArray(root.delegations)) fail('delegations must be a list');
  const delegations = (root.delegations as unknown[]).map((d, i): Delegation => {
    if (!isObj(d)) return fail(`delegations[${i}] must be a mapping`);
    const w = `delegations[${i}].`;
    const scope = isObj(d.scope) ? d.scope : fail(`${w}scope missing`);
    const id = str(d, 'id', w);
    if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) fail(`${w}id must be lower-case letters, digits and dashes`);
    return { id, grantedBy: str(d, 'granted_by', w), grantedAt: time(d, 'granted_at', w), directive: str(d, 'directive', w), approval: str(d, 'approval', w),
      expiresAt: time(d, 'expires_at', w), functionalMustFix: bool(scope, 'functional_must_fix', `${w}scope.`), security4PathContact: bool(scope, 'security4_path_contact', `${w}scope.`) };
  });
  if (new Set(delegations.map(d => d.id)).size !== delegations.length) fail('delegation ids must be unique');
  const req = sect(root, 'require'); const card = sect(root, 'card'); const audit = sect(root, 'audit'); const digest = sect(root, 'digest');
  const classesRaw = sect(root, 'classes');
  const classes: Record<string, string> = {};
  for (const [k, v] of Object.entries(classesRaw)) {
    if (!/^[a-z][a-z-]*$/.test(k) || typeof v !== 'string' || !v.trim()) fail(`classes.${k} must map a lower-case id to a label`);
    classes[k] = (v as string).trim();
  }
  if (!Object.keys(classes).length) fail('classes must not be empty');
  const crownEscalationClasses = strs(root, 'crown_escalation_classes', '');
  if (crownEscalationClasses.some(cls => cls !== 'security')) fail('crown_escalation_classes only accepts security');
  const hourKst = int(digest, 'hour_kst', 'digest.');
  if (hourKst > 23) fail('digest.hour_kst must be 0..23');
  const chips = (k: string): string[] => {
    const v = strs(card, k, 'card.');
    if (v.length > 6 || v.some(x => Array.from(x).length > 40)) fail(`card.${k} must be 1..6 chips of ≤ 40 characters`);
    return v;
  };
  const batchGroup = str(card, 'batch_group', 'card.');
  if (!/^[a-z0-9-]{1,32}$/.test(batchGroup)) fail('card.batch_group must be lower-case letters, digits and dashes');
  return {
    delegations,
    pregateStatus: strs(req, 'pregate_status', 'require.'),
    pregateCarriedOk: bool(req, 'pregate_carried_ok', 'require.'),
    rationaleMarkers: strs(req, 'rationale_markers', 'require.').map(s => s.toLowerCase()),
    rationaleAfterReview: bool(req, 'rationale_after_review', 'require.'),
    rationaleGraceMin: int(req, 'rationale_grace_min', 'require.'),
    rationaleMinChars: int(req, 'rationale_min_chars', 'require.', 1),
    rationaleAuthors: strs(req, 'rationale_authors', 'require.').map(a => a.toLowerCase()),
    ai: (() => { const a = sect(root, 'ai'); return { brain: str(a, 'brain', 'ai.'), timeoutMs: int(a, 'timeout_ms', 'ai.', 1000), reasonChars: int(a, 'reason_chars', 'ai.', 40) }; })(),
    classes, unclassifiedLabel: str(root, 'unclassified_label', ''), crownEscalationClasses: crownEscalationClasses as 'security'[],
    card: { raisedBy: str(card, 'raised_by', 'card.'), tier: str(card, 'tier', 'card.'),
      voidOnHeadChange: bool(card, 'void_on_head_change', 'card.'), voidReason: str(card, 'void_reason', 'card.'), crownVia: strs(card, 'crown_via', 'card.'),
      maxFindings: int(card, 'max_findings', 'card.', 1), findingLines: int(card, 'finding_lines', 'card.', 1), lineChars: int(card, 'line_chars', 'card.', 10),
      rationaleChars: int(card, 'rationale_chars', 'card.', 20), yesReasons: chips('yes_reasons'), noReasons: chips('no_reasons'), batchGroup,
      kind: (() => { const k = str(card, 'kind', 'card.'); if (!/^[a-z0-9-]{1,32}$/.test(k)) fail('card.kind must be lower-case letters, digits and dashes'); return k; })() },
    auditLedger: str(audit, 'ledger', 'audit.'),
    statePath: str(audit, 'state', 'audit.'),
    digest: { hourKst, kind: str(digest, 'kind', 'digest.'), sendWhenEmpty: bool(digest, 'send_when_empty', 'digest.') },
  };
}

export function loadReviewWaiverPolicy(path = process.env.ELANOUS_REVIEW_WAIVER_POLICY ?? REVIEW_WAIVER_POLICY_FILE): ReviewWaiverPolicy {
  return parseReviewWaiverPolicy(readFileSync(path, 'utf8'));
}

/** Unreadable delegation file or a missing/invalid `at` is not a card. Callers wait fail-closed. */
export function tryLoadReviewWaiverPolicy(path = process.env.ELANOUS_REVIEW_WAIVER_POLICY ?? REVIEW_WAIVER_POLICY_FILE): { ok: true; policy: ReviewWaiverPolicy } | { ok: false; why: string } {
  try {
    return { ok: true, policy: loadReviewWaiverPolicy(path) };
  } catch (e) {
    return { ok: false, why: e instanceof Error ? e.message : String(e) };
  }
}

/** The delegation in force at `now` (granted · not expired) — null = none. */
export function activeDelegation(policy: ReviewWaiverPolicy, now: Date): Delegation | null {
  const t = now.getTime();
  return policy.delegations.find(d => Date.parse(d.grantedAt) <= t && t < Date.parse(d.expiresAt)) ?? null;
}

// ── pure judgement ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface PregateFact { readonly status: string; readonly head: string; readonly carried: boolean }
export interface ReviewFact { readonly securityFindings: readonly string[]; readonly mustFix: readonly string[]; readonly reviewer: string; readonly failAt: string | null }
export interface RationaleFact { readonly at: string; readonly author: string; readonly text: string; readonly url?: string }
export interface WaiverFacts {
  readonly pr: number; readonly head: string;
  /** The head the blocking FAIL was measured on and whether it is this head or an equal PR-own diff (kit/receipt-identity). */
  readonly failHead: string; readonly reviewed: 'same-head' | 'carried' | 'changed';
  readonly pregate: PregateFact | null;
  /** null = the review row could not be read (unknown shape → repair). */
  readonly review: ReviewFact | null;
  readonly securityPathContact: boolean;
  /** null = no rationale comment (or comments unreadable). */
  readonly rationale: RationaleFact | null;
}
export type WaiverJudgement =
  | { readonly kind: 'waive'; readonly delegation: Delegation; readonly why: string }
  | { readonly kind: 'escalate'; readonly reasons: readonly string[] }
  | { readonly kind: 'repair'; readonly reasons: readonly string[] }
  | { readonly kind: 'wait'; readonly why: string };

/** The rationale comment for a FAIL: the newest comment carrying a marker (written at/after the FAIL when the policy asks). */
export function pickRationale(comments: readonly RationaleFact[], failAt: string | null, policy: ReviewWaiverPolicy): RationaleFact | null {
  const failMs = failAt ? Date.parse(failAt) : NaN;
  // A marker alone is no rationale: the comment must say why, in at least rationale_min_chars characters besides the markers.
  const substance = (t: string) => {
    let rest = t.toLowerCase();
    for (const m of policy.rationaleMarkers) rest = rest.split(m).join(' ');
    return Array.from(rest.replace(/[\s\p{P}\p{S}]+/gu, '')).length;
  };
  // Only an authorized author's comment counts (policy rationale_authors) — anyone can comment on a PR.
  const hits = comments.filter(c => policy.rationaleAuthors.includes(c.author.toLowerCase())
    && policy.rationaleMarkers.some(m => c.text.toLowerCase().includes(m)) && substance(c.text) >= policy.rationaleMinChars
    && (!policy.rationaleAfterReview || (Number.isFinite(failMs) && Date.parse(c.at) >= failMs)));
  return hits.sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).at(-1) ?? null;
}

/** OP's class of each non-security finding, in finding order: the `[<class id>]` tags of the rationale comment, one per line, in
 *  the order written (the comment format the policy documents) · a finding with no tag left = unclassified (null). */
export function classifyFindings(mustFix: readonly string[], rationale: RationaleFact | null, policy: ReviewWaiverPolicy): (string | null)[] {
  const ids = Object.keys(policy.classes);
  const tags: string[] = [];
  for (const line of (rationale?.text ?? '').split('\n')) {
    const low = line.toLowerCase();
    const hit = ids.map(id => ({ id, at: low.indexOf(`[${id}]`) })).filter(x => x.at >= 0).sort((a, b) => a.at - b.at)[0];
    if (hit) tags.push(hit.id);
  }
  return mustFix.map((_, i) => tags[i] ?? null);
}

/** ALL conditions or nothing: auto-waive · wait (only the rationale is missing, inside the grace) · escalate confirmed security findings or record repair. */
export function judgeWaiver(f: WaiverFacts, policy: ReviewWaiverPolicy, now: Date): WaiverJudgement {
  const reasons: string[] = [];
  const delegation = activeDelegation(policy, now);
  if (!delegation) reasons.push('No active standing delegation');
  if (!f.pregate) reasons.push('No verification receipt for this commit');
  else if (!policy.pregateStatus.includes(f.pregate.status)) reasons.push(`Pre-landing checks did not pass (${f.pregate.status})`);
  else if (f.pregate.head !== f.head && !f.pregate.carried) reasons.push('The verification receipt belongs to a different commit with unverified changes');
  else if (f.pregate.carried && !policy.pregateCarriedOk) reasons.push('The passing receipt belongs to a different commit');
  if (f.reviewed === 'changed') reasons.push('The current changes differ from the reviewed changes');
  const security = !!f.review && f.review.securityFindings.length > 0;
  if (!f.review) reasons.push('Review findings could not be read');
  else {
    if (security) reasons.push(`Security findings: ${f.review.securityFindings.slice(0, 2).join('; ')}`.slice(0, 200));
    if (delegation && !delegation.functionalMustFix && f.review.mustFix.length) reasons.push('Required functional fixes fall outside the standing delegation');
  }
  if (delegation && f.securityPathContact && !delegation.security4PathContact) reasons.push('Changes to security-sensitive files fall outside the standing delegation');
  let wait: string | null = null;
  if (!f.rationale) {
    const failMs = f.review?.failAt ? Date.parse(f.review.failAt) : NaN;
    const graceEnd = failMs + policy.rationaleGraceMin * 60_000;
    if (Number.isFinite(failMs) && now.getTime() < graceEnd) wait = `Waiting for a rationale comment until ${new Date(graceEnd).toISOString()}`;
    else reasons.push('The pull request has no rationale comment');
  }
  if (reasons.length) return { kind: security && policy.crownEscalationClasses.includes('security') ? 'escalate' : 'repair', reasons };
  if (wait) return { kind: 'wait', why: wait };
  return { kind: 'waive', delegation: delegation!, why: `과한 리뷰(보안 아닌 지적 ${f.review!.mustFix.length}건) · pregate ${f.pregate!.status} · 근거 ${f.rationale!.author}` };
}

/** The reason of an auto-waiver: the rationale comment (linked) ⊕ every finding with OP's class ⊕ the delegation id. */
export function composeAutoReason(o: { delegation: Delegation; rationale: RationaleFact; review: ReviewFact; classes: readonly (string | null)[] }, policy: ReviewWaiverPolicy): string {
  const label = (c: string | null) => (c ? policy.classes[c] ?? c : policy.unclassifiedLabel);
  return [
    `Automatic waiver under delegation ${o.delegation.id}`,
    `Rationale: ${o.rationale.url ?? 'pull request comment'} — ${o.rationale.author}`,
    ...o.review.mustFix.map((f, i) => `${i + 1}) [${label(o.classes[i] ?? null)}] ${f.replace(/\s+/g, ' ').slice(0, 200)}`),
  ].join('\n');
}

// ── AI reason ───────────────────────────────────────────────────────────────────────────────────────────────────────────────

export const REVIEW_WAIVER_REASON_GRAPH = resolve(import.meta.dir, '../../graphs/land/review-waiver-reason.yaml');
export type ReasonSource = 'ai' | 'custom' | 'template';
export interface AiReasonInput {
  readonly pr: number; readonly title: string; readonly securityFindings: readonly string[]; readonly mustFix: readonly string[];
  readonly rationale: string | null; readonly diffStats: string | null;
  /** The review row could not be read: nothing about the findings is known (never «0 findings»). */
  readonly unreadable?: boolean;
}
export interface AiReason { readonly reason: string; readonly classes: readonly (string | null)[]; readonly source: 'ai' | 'template'; readonly error?: string }
export type CallLlm = (prompt: string) => Promise<string>;

/** The reason when the AI is unavailable: counts ⊕ OP's rationale (never blocks a card or a waiver). */
export function templateReason(i: AiReasonInput, policy: ReviewWaiverPolicy): string {
  // States the facts only (no claim that the findings are harmless — that is the signer's judgement or the delegation's conditions).
  const head = i.unreadable ? 'Review findings could not be read. Verify them before signing.' : i.securityFindings.length ? `Verify the ${i.securityFindings.length} security findings before signing.` : `Open non-security findings: ${i.mustFix.length}.`;
  return cut(`${head}${i.rationale ? ` Rationale: ${i.rationale}` : ''}`, policy.ai.reasonChars);
}

/** Draft the reason with the LLM node of graphs/land/review-waiver-reason.yaml — hard timeout (policy ai.timeout_ms) · any failure
 *  (no LLM · timeout · malformed answer) = the template reason with source `template`. Never throws. */
export async function draftAiReason(i: AiReasonInput, policy: ReviewWaiverPolicy, callLLM: CallLlm | null, o: { root: string; graphPath?: string; runGraph?: RunReviewWaiverOptions['runGraph'] }): Promise<AiReason> {
  const fallback = (error: string): AiReason => ({ reason: templateReason(i, policy), classes: [], source: 'template', error });
  if (!callLLM) return fallback('no LLM');
  if (i.unreadable) return fallback('review unreadable');
  const ids = Object.keys(policy.classes);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const run = o.runGraph ?? (await import('../graph-runner/runner.js')).runGraph;
    const input = { pr: i.pr, title: i.title, security_findings: i.securityFindings, findings: i.mustFix, rationale: i.rationale, diff_stats: i.diffStats, allowed_classes: ids };
    const graph = run(o.graphPath ?? REVIEW_WAIVER_REASON_GRAPH, { quiet: true, input: JSON.stringify(input), deps: { root: o.root, callLLM } } as Parameters<typeof run>[1]);
    const late = new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error(`timeout ${policy.ai.timeoutMs}ms`)), policy.ai.timeoutMs); });
    const state = await Promise.race([graph, late]);
    // The graph has one LLM node: its answer is the last successful node output that carries a `reason`.
    const parsed = [...state.nodes].reverse().filter(n => n.ok).map((n) => {
      try { return JSON.parse(typeof n.output === 'string' ? n.output : JSON.stringify(n.output ?? null)) as { reason?: unknown; classes?: unknown } | null; } catch { return null; }
    });
    const j = parsed.find(x => x && typeof x.reason === 'string') ?? {};
    const reason = typeof j.reason === 'string' ? j.reason.replace(/\s+/g, ' ').trim() : '';
    if (!reason) return fallback('empty AI reason');
    const classes = (typeof j.classes === 'string' ? j.classes.split(',') : []).map(c => { const t = c.trim().toLowerCase(); return ids.includes(t) ? t : null; });
    return { reason: cut(reason, policy.ai.reasonChars), classes: i.mustFix.map((_, k) => classes[k] ?? null), source: 'ai' };
  } catch (error) {
    return fallback(error instanceof Error ? error.message.slice(0, 120) : 'unknown');
  } finally { if (timer) clearTimeout(timer); }
}

/** Break-glass reason: a typed reason wins (custom) · else the AI draft (ai) · else the template (template). Keeps the AI draft. */
export async function resolveWaiverReason(custom: string | undefined, draft: () => Promise<AiReason>): Promise<{ reason: string; reasonSource: ReasonSource; aiDraft?: string }> {
  if (custom?.trim()) return { reason: custom.trim(), reasonSource: 'custom' };
  const d = await draft();
  return d.source === 'ai' ? { reason: d.reason, reasonSource: 'ai', aiDraft: d.reason } : { reason: d.reason, reasonSource: 'template' };
}

// ── ports ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface CardLedger {
  list(filters: { status?: 'open' | 'decided' | 'all' }): DecisionEntry[];
  raiseOnce(input: RaiseInput, ref: string): DecisionEntry;
  withdraw(id: string, reason: string): DecisionEntry;
}
export type PrState = 'OPEN' | 'MERGED' | 'CLOSED';
export interface ReviewWaiverPorts {
  now(): Date;
  /** Land state root: the waiver ledger, the audit ledger and the run state live under it. */
  readonly stateRoot: string;
  listPrs(): Promise<PrInfo[]>;
  /** The live review admission of this PR@head (review-hold.ts) · null = not wired. */
  admission(pr: PrInfo): ReviewAdmission | null;
  pregate(pr: PrInfo): PregateFact | null;
  /** The residual findings of the FAIL measured on `failHead` (existing classifier) · null = unreadable. */
  review(pr: number, failHead: string): ReviewFact | null;
  securityPathContact(pr: PrInfo): boolean;
  /** PR comments (issue comments, every page) · throws = unreadable (treated as «no rationale»). */
  comments(pr: number): Promise<RationaleFact[]>;
  /** One bot comment on the PR → posted? */
  comment(pr: number, body: string): Promise<boolean>;
  /** The PR's state when it is no longer in the open list (merged · closed) · null = unknown. */
  prState(pr: number): Promise<PrState | null>;
  /** The PR as it is right now (fresh read · its current head) · null = unreadable. */
  prNow(pr: number): Promise<PrInfo | null>;
  /** PR page URL (the card links the PR, its diff and the rationale) · null = unknown. */
  prUrl(pr: number): string | null;
  /** «+A −D · N files» of the PR-own diff · null = unmeasured. */
  diffStats(pr: PrInfo): string | null;
  readonly ledger: CardLedger;
  /** The Telegram message id of the decision card (the card service's state) · null = unknown. */
  cardMessage(decisionId: string): string | null;
  /** A status line on the card (the card service edits the message on its next tick). */
  cardStatus(decisionId: string, line: string): void;
  /** Platform user ids of the CROWN (the Telegram decision owner). */
  crownIds(): readonly string[];
  /** NO: hand the PR back to its owner with the reason and the findings (mail when `mail` · PR comment) → what went out. */
  sendBack(pr: { number: number; author: string; title: string }, head: string, reason: string, findings: readonly string[], decisionId: string, o: { mail: boolean; comment: boolean }): Promise<{ mailed: boolean; commented: boolean }>;
  /** One report line to the CROWN (Telegram report route) → delivered? */
  digest(text: string, kind: string): Promise<boolean>;
  /** Observation (debug log). */
  event?(row: Record<string, unknown>): void;
  reviewHoldPolicy?(): ReviewHoldPolicy;
  /** The LLM of the AI reason node (brain door · policy ai.brain) · null = none (template reasons). */
  readonly callLLM?: CallLlm | null;
  /** Graph runner seam for the AI reason graph (tests). */
  readonly runGraph?: RunReviewWaiverOptions['runGraph'];
}

export interface ReviewWaiverResult {
  status: string; path: string[];
  waived: { pr: number; head: string; delegation: string; reason: string }[];
  escalated: { pr: number; head: string; decision: string; reasons: readonly string[]; batchYes: boolean }[];
  repair: { pr: number; head: string; reasons: readonly string[] }[];
  waiting: { pr: number; head: string; why: string }[];
  signed: { pr: number; head: string; decision: string; message: string | null; reason: string }[];
  sentBack: { pr: number; head: string; decision: string; reason: string }[];
  voided: { pr: number; head: string; decision: string; why: string }[];
  refused: { pr: number; head: string; decision: string; why: string }[];
  landed: { pr: number; decision: string; state: PrState }[];
  digest: { sent: boolean; count: number } | null;
}
export const emptyReviewWaiverResult = (): ReviewWaiverResult => ({ status: 'unstarted', path: [], waived: [], escalated: [], repair: [], waiting: [], signed: [], sentBack: [], voided: [], refused: [], landed: [], digest: null });

/** `sending-back` = a valid NO whose mail or PR comment is still being retried — already an answer (never re-judged). */
type Settled = 'signed' | 'sent-back' | 'sending-back' | 'refused' | 'void' | 'held';
interface RunState { settled: Record<string, Settled>; mailed: Record<string, true>; commented?: Record<string, true>; finished: Record<string, PrState>; digestDay?: string }
function readState(p: string): RunState {
  try {
    const j = JSON.parse(readFileSync(p, 'utf8')) as Partial<RunState>;
    return { settled: isObj(j.settled) ? j.settled as Record<string, Settled> : {}, mailed: isObj(j.mailed) ? j.mailed as Record<string, true> : {},
      finished: isObj(j.finished) ? j.finished as Record<string, PrState> : {}, ...(isObj(j.commented) ? { commented: j.commented as Record<string, true> } : {}), ...(typeof j.digestDay === 'string' ? { digestDay: j.digestDay } : {}) };
  } catch { return { settled: {}, mailed: {}, finished: {} }; }
}
function writeState(p: string, s: RunState): void {
  mkdirSync(dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(s, null, 2));
  renameSync(tmp, p);
}

export interface AuditRow { at: string; pr: number; head: string; actor: string; outcome: string; [k: string]: unknown }
export function readAudit(stateRoot: string, policy: ReviewWaiverPolicy): AuditRow[] {
  const p = join(stateRoot, policy.auditLedger);
  if (!existsSync(p)) return [];
  return readFileSync(p, 'utf8').split('\n').flatMap((l) => { try { const j = JSON.parse(l) as AuditRow; return typeof j.pr === 'number' ? [j] : []; } catch { return []; } });
}

/** One clause, at most `max` characters, never more than one sentence (decision SCQA fields: ≤ 2 sentences · ≤ 240 chars). */
/** Whitespace folded and cut to `max` characters — sentences kept (the AI reason is one or two sentences by design). */
const cut = (s: string, max: number): string => {
  const flat = s.replace(/\s+/g, ' ').trim();
  return Array.from(flat).length > max ? `${Array.from(flat).slice(0, max - 1).join('')}…` : flat;
};
const clause = (s: string, max: number): string => {
  const flat = s.replace(/\s+/g, ' ').replace(/[.!?。！？]+(?=\s|$)/g, ' ·').trim();
  return Array.from(flat).length > max ? `${Array.from(flat).slice(0, max - 1).join('')}…` : flat;
};
/** A finding collapsed to at most `lines` lines of `width` characters (mobile card). */
const collapse = (s: string, lines: number, width: number): string => {
  const chars = Array.from(s.replace(/\s+/g, ' ').trim());
  const out: string[] = [];
  for (let i = 0; i < chars.length && out.length < lines; i += width) out.push(chars.slice(i, i + width).join(''));
  if (chars.length > lines * width) out[out.length - 1] = `${Array.from(out.at(-1)!).slice(0, width - 1).join('')}…`;
  return out.join('\n   ');
};
const kstDay = (d: Date): string => new Date(d.getTime() + 9 * 3600_000).toISOString().slice(0, 10);
const kstHour = (d: Date): number => new Date(d.getTime() + 9 * 3600_000).getUTCHours();
const kstClock = (d: Date): string => new Date(d.getTime() + 9 * 3600_000).toISOString().slice(11, 16);

// ── handlers ────────────────────────────────────────────────────────────────────────────────────────────────────────────────

interface Candidate { pr: PrInfo; failHead: string; reviewed: WaiverFacts['reviewed']; why: string }

/** The handlers bound to one run (exported for the graph runner registry and tests). */
export function reviewWaiverHandlers(ports: ReviewWaiverPorts, policy: ReviewWaiverPolicy, out: ReviewWaiverResult): Record<string, InProcessHandler> {
  const ok = (result: Record<string, unknown>, outcome = 'ok'): InProcessHandlerResult => ({ ok: true, outcome, result });
  const now = ports.now();
  const at = now.toISOString();
  const statePath = join(ports.stateRoot, policy.statePath);
  const state = readState(statePath);
  let dirty = false;
  const save = () => { if (dirty) { writeState(statePath, state); dirty = false; } };
  const audit = (row: Omit<AuditRow, 'at'>): void => {
    const p = join(ports.stateRoot, policy.auditLedger);
    mkdirSync(dirname(p), { recursive: true });
    appendFileSync(p, JSON.stringify({ at, ...row }) + '\n');
    try { ports.event?.({ event: `review-waiver.${row.outcome}`, pr: row.pr, head: row.head, actor: row.actor }); } catch { /* observation only */ }
  };
  let lastRepair: Map<string, string> | undefined;
  const recordRepair = (c: Candidate, reasons: readonly string[], failAt: string | null, pregate: PregateFact | null): void => {
    if (!lastRepair) {
      lastRepair = new Map();
      for (const row of readLedger(ports.stateRoot)) {
        if (row.event === 'review-waiver-repair') lastRepair.set(`${row.pr}:${row.head}`, row.ctx ?? '');
      }
    }
    const key = `${c.pr.number}:${c.pr.head}`;
    const receiptMissing = !pregate || ['UNREADABLE', 'OTHER-HEAD'].includes(pregate.status)
      || (pregate.head !== c.pr.head && !pregate.carried);
    const ctx = JSON.stringify([failAt, pregate?.status, reasons]);
    if (lastRepair.get(key) === ctx) return;
    appendLedger(ports.stateRoot, {
      at, pr: c.pr.number, head: c.pr.head, mode: 'live', event: 'review-waiver-repair', ctx,
      why: reasons.join(' · '),
      next: receiptMissing
        ? { owner: 'land-graph', action: 'Run pregate for this head' }
        : { owner: c.pr.author || policy.card.raisedBy, action: 'Resolve the blocking checks and review findings' },
    });
    lastRepair.set(key, ctx);
    out.repair.push({ pr: c.pr.number, head: c.pr.head, reasons });
    audit({ pr: c.pr.number, head: c.pr.head, actor: 'system', owner: policy.card.raisedBy, outcome: 'repair', reasons, failAt });
  };
  const holdPolicy = (): ReviewHoldPolicy => ports.reviewHoldPolicy?.() ?? loadReviewHoldPolicy();
  const label = (c: string | null) => (c ? policy.classes[c] ?? c : policy.unclassifiedLabel);
  let prs: PrInfo[] = [];
  const candidates: Candidate[] = [];
  let cards: DecisionEntry[] = [];
  const toWaive: { c: Candidate; j: Extract<WaiverJudgement, { kind: 'waive' }>; review: ReviewFact; rationale: RationaleFact }[] = [];
  const toEscalate: { c: Candidate; j: Extract<WaiverJudgement, { kind: 'escalate' }>; review: ReviewFact; rationale: RationaleFact | null }[] = [];
  const findingsOf = (r: ReviewFact | null): string[] => (r ? [...r.securityFindings.map(s => `[보안 4종] ${s}`), ...r.mustFix] : [])
    .slice(0, policy.card.maxFindings).map(s => clause(s, policy.card.findingLines * policy.card.lineChars));
  /** A crown answer = a human decision on a crown surface by the CROWN's own platform id. */
  const crownSigned = (e: DecisionEntry): boolean => {
    const by = e.decidedBy;
    return by?.kind === 'human' && !!by.via && policy.card.crownVia.includes(by.via) && !!by.platformUserId && ports.crownIds().includes(by.platformUserId);
  };
  const draft = (pr: PrInfo, review: ReviewFact | null, rationale: RationaleFact | null): Promise<AiReason> => draftAiReason({
    pr: pr.number, title: pr.title, securityFindings: review?.securityFindings ?? [], mustFix: review?.mustFix ?? [], unreadable: !review,
    rationale: rationale ? clause(rationale.text, policy.card.rationaleChars) : null, diffStats: (() => { try { return ports.diffStats(pr); } catch { return null; } })(),
  }, policy, ports.callLLM ?? null, { root: join(ports.stateRoot, dirname(policy.statePath), 'review-waiver-reason-runs'), ...(ports.runGraph ? { runGraph: ports.runGraph } : {}) });
  /** The newest FAIL blocking this PR's current head now (live admission: this head or the equal-diff head it carries from) — its
   *  review time · `none` = no FAIL blocks it any more · unknown = unreadable. */
  const currentFailAt = (pr: PrInfo | undefined, fallbackHead: string, prNumber: number): string => {
    let head = fallbackHead;
    if (pr) {
      let a: ReviewAdmission | null = null;
      try { a = ports.admission(pr); } catch { a = null; }
      if (a && (a.admit || a.cls !== 'review-fail')) return 'none';
      if (a) head = a.carried?.fromHead ?? pr.head;
    }
    try { return ports.review(prNumber, head)?.failAt ?? FAIL_AT_UNKNOWN; } catch { return FAIL_AT_UNKNOWN; }
  };
  const cardFailAtOf = (e: DecisionEntry): string | undefined =>
    e.refs?.find(r => r.startsWith(FAIL_AT_REF_PREFIX))?.slice(FAIL_AT_REF_PREFIX.length);
  const newerThanCardFail = (failAt: string, card: DecisionEntry): boolean => {
    const cardFailMs = Date.parse(cardFailAtOf(card) ?? '');
    // Older cards without a known FAIL timestamp retain the creation-time comparison.
    const baseline = Number.isFinite(cardFailMs) ? cardFailMs : Date.parse(card.raisedAt ?? card.importedAt ?? '');
    return Date.parse(failAt) > baseline;
  };
  const actorOf = (e: DecisionEntry): string => (e.decidedBy?.kind === 'auto' ? `auto:${e.decidedBy.agent}` : e.decidedBy?.kind === 'human' ? `human:${e.decidedBy.via ?? '?'}` : 'unknown');

  return {
    'review-waiver-collect': async () => {
      prs = (await ports.listPrs()).filter(p => p.state === 'OPEN');
      for (const pr of prs) {
        if (pr.draft) continue;
        let a: ReviewAdmission | null;
        try { a = ports.admission(pr); } catch { a = null; }
        if (!a || a.admit || a.cls !== 'review-fail') continue;
        candidates.push({ pr, failHead: a.carried?.fromHead ?? pr.head, reviewed: a.carried ? 'carried' : 'same-head', why: a.why });
      }
      cards = ports.ledger.list({ status: 'all' }).filter(e => parseReviewWaiverRef(e.refs));
      return ok({ prs: prs.length, candidates: candidates.length, cards: cards.length });
    },
    'review-waiver-settle': async () => {
      const byNumber = new Map(prs.map(p => [p.number, p]));
      for (const e of cards) {
        const ref = parseReviewWaiverRef(e.refs)!;
        if (e.status === 'decided' && (!state.settled[e.id] || state.settled[e.id] === 'sending-back' || state.settled[e.id] === 'held')) {
          const message = ports.cardMessage(e.id);
          const reason = (e.note ?? '').trim();
          const pr = byNumber.get(ref.pr);
          // The signature names its Telegram message: until the card service has recorded it, the answer waits (next tick).
          if (!message && crownSigned(e)) { out.waiting.push({ pr: ref.pr, head: ref.head, why: `decision ${e.id}: card message id not recorded yet` }); continue; }
          // Fail closed: only the CROWN's own Telegram answer, only with a reason. An invalid answer leaves the review blocked.
          const refuse = (why: string) => {
            out.refused.push({ pr: ref.pr, head: ref.head, decision: e.id, why });
            audit({ pr: ref.pr, head: ref.head, actor: actorOf(e), outcome: 'signature-refused', decision: e.id, why });
            ports.cardStatus(e.id, `⛔ 서명으로 인정 안 됨 — ${why}`);
            state.settled[e.id] = 'refused'; dirty = true;
          };
          if (!crownSigned(e)) { refuse(`대표 텔레그램 서명 아님(${actorOf(e)})`); continue; }
          if (!reason) { refuse('사유 없음 — 사유는 필수'); continue; }
          const via = (e.decidedBy as { via: string }).via;
          const platformUserId = (e.decidedBy as { platformUserId: string }).platformUserId;
          {
            // The answer covers exactly the card's head of the still-open PR (YES and NO): a head change or a closed PR in between voids it.
            if (!pr || pr.head !== ref.head) {
              const why = !pr ? 'PR 이 더 이상 열려 있지 않음' : `${policy.card.voidReason} (${ref.head.slice(0, 12)} → ${pr.head.slice(0, 12)})`;
              out.voided.push({ pr: ref.pr, head: ref.head, decision: e.id, why });
              audit({ pr: ref.pr, head: ref.head, actor: 'CROWN', via, outcome: 'signature-void', decision: e.id, choice: e.choice ?? null, why, reason });
              ports.cardStatus(e.id, `↩️ ${why}`);
              state.settled[e.id] = 'void'; dirty = true;
              continue;
            }
            // … and exactly the FAIL on the card: a newer FAIL (e.g. a new security finding) since the card voids it — judged again.
            const cardFailAt = cardFailAtOf(e) ?? null;
            const failHead0 = e.refs?.find(r => r.startsWith(FAIL_HEAD_REF_PREFIX))?.slice(FAIL_HEAD_REF_PREFIX.length) ?? ref.head;
            // Re-read through the current head's admission: a newer FAIL on the current head (not only on the carried one) counts.
            const nowFailAt = currentFailAt(pr, failHead0, ref.pr);
            if (cardFailAt === FAIL_AT_UNKNOWN && nowFailAt !== FAIL_AT_UNKNOWN) {
              // A card raised on an unreadable review: once the review reads again (or no FAIL blocks) the answer is void and judged again
              // on what the review really says — never signed blind, never stuck.
              const why = nowFailAt === 'none' ? '이 head 를 막는 FAIL 이 더는 없음 · 무효' : '리뷰를 다시 읽음 · 새로 판정 · 무효';
              out.voided.push({ pr: ref.pr, head: ref.head, decision: e.id, why });
              audit({ pr: ref.pr, head: ref.head, actor: 'CROWN', via, outcome: 'signature-void', decision: e.id, choice: e.choice ?? null, why, reason });
              ports.cardStatus(e.id, `↩️ ${why}`);
              state.settled[e.id] = 'void'; dirty = true;
              continue;
            }
            const unconfirmed = !cardFailAt || cardFailAt === FAIL_AT_UNKNOWN || nowFailAt === FAIL_AT_UNKNOWN;
            if (unconfirmed && e.choice === 'a') {
              // The FAIL's identity cannot be confirmed (unreadable review · a card without its FAIL time): a YES is held, never signed
              // blind (a NO only sends the PR back to its owner, so it is processed — it waives nothing).
              out.waiting.push({ pr: ref.pr, head: ref.head, why: `decision ${e.id}: FAIL identity unconfirmed (card ${cardFailAt ?? '-'} · now ${nowFailAt ?? '-'})` });
              if (state.settled[e.id] !== 'held') { ports.cardStatus(e.id, '⏳ 리뷰를 읽을 수 없어 YES 보류 · 리뷰가 다시 읽히면 새 카드'); state.settled[e.id] = 'held'; dirty = true; }
              continue;
            }
            if (!unconfirmed && cardFailAt !== nowFailAt) {
              const why = nowFailAt === 'none' ? '이 head 를 막는 FAIL 이 더는 없음 · 무효' : `카드 이후 새 리뷰 FAIL (${nowFailAt}) · 무효`;
              out.voided.push({ pr: ref.pr, head: ref.head, decision: e.id, why });
              audit({ pr: ref.pr, head: ref.head, actor: 'CROWN', via, outcome: 'signature-void', decision: e.id, choice: e.choice ?? null, why, reason });
              ports.cardStatus(e.id, `↩️ ${why}`);
              state.settled[e.id] = 'void'; dirty = true;
              continue;
            }
          }
          // The AI draft rides on the card's option (defaultReason): the one-tap «AI 사유로» = ai · a chip or a typed reply = custom.
          const aiDraft = e.options.find(o => o.key === e.choice)?.defaultReason;
          const reasonSource: ReasonSource = aiDraft && reason === aiDraft ? (e.refs?.includes(REASON_TEMPLATE_REF) ? 'template' : 'ai') : 'custom';
          if (e.choice === 'a') {
            // Read the PR again right before the signature is written: a head that moved (or a PR closed) since collect voids the YES.
            const fresh = await ports.prNow(ref.pr).catch(() => null);
            if (!fresh || fresh.state !== 'OPEN' || fresh.head !== ref.head) {
              if (!fresh) { out.waiting.push({ pr: ref.pr, head: ref.head, why: `decision ${e.id}: PR unreadable before signing · retried` }); continue; }
              const why = fresh.state !== 'OPEN' ? `PR ${fresh.state} · 무효` : `${policy.card.voidReason} (${fresh.head.slice(0, 12)})`;
              out.voided.push({ pr: ref.pr, head: ref.head, decision: e.id, why });
              audit({ pr: ref.pr, head: ref.head, actor: 'CROWN', via, outcome: 'signature-void', decision: e.id, choice: e.choice ?? null, why, reason });
              ports.cardStatus(e.id, `↩️ ${why}`);
              state.settled[e.id] = 'void'; dirty = true;
              continue;
            }
            writeReviewWaiver(ports.stateRoot, holdPolicy(), {
              pr: ref.pr, head: ref.head, by: 'CROWN', via, ref: `${e.id}${message ? `:msg:${message}` : ''}`,
              reason: `대표 ${via} 서명 · 사유: ${reason} · decision ${e.id}${message ? ` · message ${message}` : ''}`.slice(0, 300),
              reasonSource, ...(aiDraft ? { aiDraft } : {}),
            }, now);
            out.signed.push({ pr: ref.pr, head: ref.head, decision: e.id, message, reason });
            audit({ pr: ref.pr, head: ref.head, actor: 'CROWN', via, outcome: 'crown-signed', decision: e.id, message, platformUserId, reason, reasonSource, aiDraft: aiDraft ?? null });
            void ports.comment(ref.pr, `[리뷰 면제 · 대표 서명] head ${ref.head.slice(0, 12)} · 사유${reasonSource === 'ai' ? '(🤖 AI 사유)' : ''}: ${reason} · 결정 ${e.id} (${via}${message ? ` · message ${message}` : ''})`).catch(() => false);
            ports.cardStatus(e.id, `✅ 서명됨 ${kstClock(now)} · 사유: ${reason} · 열차 탑승`);
            state.settled[e.id] = 'signed'; dirty = true;
          } else {
            // The FAIL may have been measured on an earlier head of the same diff (the card records it).
            const failHead = e.refs?.find(r => r.startsWith(FAIL_HEAD_REF_PREFIX))?.slice(FAIL_HEAD_REF_PREFIX.length) ?? ref.head;
            // The owner gets every finding in full (the card's cut is for display only).
            const findings = (() => { try { const r = ports.review(ref.pr, failHead); return r ? [...r.securityFindings.map(x => `[보안 4종] ${x}`), ...r.mustFix] : []; } catch { return []; } })();
            const commented0 = !!state.commented?.[e.id];
            const sent = await ports.sendBack({ number: ref.pr, author: pr?.author ?? '', title: pr?.title ?? e.title }, ref.head, reason, findings, e.id, { mail: !state.mailed[e.id], comment: !commented0 })
              .catch(() => ({ mailed: false, commented: false }));
            if (sent.mailed) { state.mailed[e.id] = true; dirty = true; }
            if (sent.commented && !commented0) { (state.commented ??= {})[e.id] = true; dirty = true; }
            sent.commented = !!state.commented?.[e.id];
            // Settled only when the owner has both the mail and the PR comment — otherwise the next tick retries the missing part.
            if (!state.mailed[e.id] || !sent.commented) { state.settled[e.id] = 'sending-back'; dirty = true; audit({ pr: ref.pr, head: ref.head, actor: 'CROWN', via, outcome: 'send-back-retry', decision: e.id, mailed: !!state.mailed[e.id], commented: sent.commented }); continue; }
            out.sentBack.push({ pr: ref.pr, head: ref.head, decision: e.id, reason });
            audit({ pr: ref.pr, head: ref.head, actor: 'CROWN', via, outcome: 'sent-back', decision: e.id, message, platformUserId, reason, reasonSource, aiDraft: aiDraft ?? null, findings });
            ports.cardStatus(e.id, `❌ 반송됨 ${kstClock(now)} · 사유: ${reason} · 주인에게`);
            state.settled[e.id] = 'sent-back'; dirty = true;
          }
          continue;
        }
        // A signed card follows its PR to the end: «착지됨» once merged.
        if (e.status === 'decided' && state.settled[e.id] === 'signed' && !state.finished[e.id] && !byNumber.has(ref.pr)) {
          const s = await ports.prState(ref.pr).catch(() => null);
          if (s && s !== 'OPEN') {
            ports.cardStatus(e.id, s === 'MERGED' ? `🚆 착지됨 ${kstClock(now)}` : `PR 닫힘 ${kstClock(now)}`);
            out.landed.push({ pr: ref.pr, decision: e.id, state: s });
            state.finished[e.id] = s; dirty = true;
          }
          continue;
        }
        if (e.status !== 'open') continue;
        const pr = byNumber.get(ref.pr);
        const openFailHead = e.refs?.find(r => r.startsWith(FAIL_HEAD_REF_PREFIX))?.slice(FAIL_HEAD_REF_PREFIX.length) ?? ref.head;
        const newFail = (): boolean => newerThanCardFail(currentFailAt(pr, openFailHead, ref.pr), e);
        // A head change, a closed PR, or a newer FAIL than the one on the card (stale findings) → void · the next card shows the new FAIL.
        const legacyWithoutSecurity = !e.refs?.includes('class:security') && (() => {
          try { return ports.review(ref.pr, openFailHead)?.securityFindings.length === 0; } catch { return false; }
        })();
        const why = !pr ? 'Pull request is closed' : policy.card.voidOnHeadChange && pr.head !== ref.head ? policy.card.voidReason
          : newFail() ? 'A newer failed review superseded this card' : legacyWithoutSecurity ? 'Returned to the landing train for repair' : null;
        if (!why) continue;
        try { cards[cards.indexOf(e)] = ports.ledger.withdraw(e.id, why); } catch { continue; }
        out.voided.push({ pr: ref.pr, head: ref.head, decision: e.id, why });
        audit({ pr: ref.pr, head: ref.head, actor: 'system', outcome: 'card-void', decision: e.id, why, ...(pr ? { newHead: pr.head } : {}) });
      }
      save();
      return ok({ signed: out.signed.length, sentBack: out.sentBack.length, voided: out.voided.length, refused: out.refused.length });
    },
    'review-waiver-judge': async () => {
      // A FAIL whose card got a valid crown answer (YES is admitted by now · NO stays with the owner) is not judged again on that head.
      // Keyed on the FAIL too: an answer covers the FAIL on its card, never a newer one.
      // An answer held by settle (FAIL identity unconfirmed) also covers its FAIL: no second card while it waits.
      const answered = new Set(cards.filter(e => state.settled[e.id] === 'signed' || state.settled[e.id] === 'sent-back' || state.settled[e.id] === 'sending-back'
        || (e.status === 'decided' && (!state.settled[e.id] || state.settled[e.id] === 'held')))
        .map(e => { const r = parseReviewWaiverRef(e.refs)!; return `${r.pr}:${r.head}:${cardFailAtOf(e) ?? FAIL_AT_UNKNOWN}`; }));
      for (const c of candidates) {
        let review: ReviewFact | null; try { review = ports.review(c.pr.number, c.failHead); } catch { review = null; }
        if (answered.has(`${c.pr.number}:${c.pr.head}:${review?.failAt ?? FAIL_AT_UNKNOWN}`)) continue;
        const pregate = (() => { try { return ports.pregate(c.pr); } catch { return null; } })();
        // Comments are read for every readable FAIL: they decide the auto-waiver and put OP's rationale and classes on the card
        // (a security finding still never auto-waives nor batch-signs).
        let rationale: RationaleFact | null = null;
        if (review) {
          try { rationale = pickRationale(await ports.comments(c.pr.number), review.failAt, policy); } catch { rationale = null; }
        }
        const facts: WaiverFacts = { pr: c.pr.number, head: c.pr.head, failHead: c.failHead, reviewed: c.reviewed, pregate, review,
          securityPathContact: (() => { try { return ports.securityPathContact(c.pr); } catch { return true; } })(), rationale };
        const j = judgeWaiver(facts, policy, now);
        if (j.kind === 'waive') toWaive.push({ c, j, review: review!, rationale: rationale! });
        else if (j.kind === 'escalate') toEscalate.push({ c, j, review: review!, rationale });
        else if (j.kind === 'repair') recordRepair(c, j.reasons, review?.failAt ?? null, pregate);
        else if (j.kind === 'wait') out.waiting.push({ pr: c.pr.number, head: c.pr.head, why: j.why });
      }
      return ok({ act: toWaive.length + toEscalate.length, waive: toWaive.length, escalate: toEscalate.length, waiting: out.waiting.length });
    },
    'review-waiver-waive': async () => {
      for (const { c, j, review, rationale } of toWaive) {
        const actor = `delegation:${j.delegation.id}`;
        // Always the AI reason on the delegation path (template when the AI fails) · OP's classes first, the AI's for the rest.
        const ai = await draft(c.pr, review, rationale);
        // Re-verify right before writing (the draft took time): still the same FAIL on this head and the delegation still in force.
        // The PR is read again (its head may have moved while drafting): the waiver is written only for the head that is still current.
        const fresh = await ports.prNow(c.pr.number).catch(() => null);
        const headOk = !!fresh && fresh.state === 'OPEN' && fresh.head === c.pr.head;
        const stillAt = headOk ? currentFailAt(fresh, c.failHead, c.pr.number) : 'head-moved';
        // An unknown FAIL identity (either side unreadable) is never «the same FAIL»: held and judged again.
        const sameFail = !!review.failAt && stillAt !== FAIL_AT_UNKNOWN && stillAt === review.failAt;
        if (!headOk || !sameFail || !activeDelegation(policy, ports.now())) {
          const why = headOk ? `FAIL ${stillAt}` : `head ${fresh ? `${fresh.state} ${fresh.head.slice(0, 12)}` : 'unreadable'}`;
          out.waiting.push({ pr: c.pr.number, head: c.pr.head, why: `state changed while drafting (${why}) · judged again next tick` });
          audit({ pr: c.pr.number, head: c.pr.head, actor: `delegation:${j.delegation.id}`, outcome: 'auto-waive-skipped', why });
          continue;
        }
        const op = classifyFindings(review.mustFix, rationale, policy);
        const classes = op.map((x, k) => x ?? ai.classes[k] ?? null);
        const reasonSource: ReasonSource = ai.source;
        const reason = `${ai.source === 'ai' ? '🤖 AI-proposed reason' : 'Summary'}: ${ai.reason}\n${composeAutoReason({ delegation: j.delegation, rationale, review, classes }, policy)}`;
        writeReviewWaiver(ports.stateRoot, holdPolicy(), { pr: c.pr.number, head: c.pr.head, by: `DELEGATION:${j.delegation.id}`, reason: reason.replace(/\n/g, ' · ').slice(0, 300), via: 'policy', ref: j.delegation.id,
          reasonSource, ...(ai.source === 'ai' ? { aiDraft: ai.reason } : {}) }, now);
        out.waived.push({ pr: c.pr.number, head: c.pr.head, delegation: j.delegation.id, reason });
        audit({ pr: c.pr.number, head: c.pr.head, actor, outcome: 'auto-waived', title: c.pr.title.slice(0, 120), why: j.why, reason, reasonSource, aiDraft: ai.source === 'ai' ? ai.reason : null, ...(ai.error ? { aiError: ai.error } : {}), rationale: rationale.url ?? null, expiresAt: j.delegation.expiresAt });
        const posted = await ports.comment(c.pr.number, `Review waived under standing delegation for commit ${c.pr.head.slice(0, 12)}.\n${reason}\nDelegation: ${j.delegation.id} (expires ${j.delegation.expiresAt})`).catch(() => false);
        if (!posted) audit({ pr: c.pr.number, head: c.pr.head, actor, outcome: 'comment-failed' });
        // An open card for this head is answered by the delegation now.
        for (const e of cards) {
          const r = parseReviewWaiverRef(e.refs)!;
          if (e.status === 'open' && r.pr === c.pr.number && r.head === c.pr.head) { try { ports.ledger.withdraw(e.id, `위임 자동 면제 (${actor})`); } catch { /* closed meanwhile */ } }
        }
      }
      return ok({ waived: toWaive.length });
    },
    'review-waiver-escalate': async () => {
      for (const { c, j, review, rationale } of toEscalate) {
        const history = cards.filter(e => {
          const ref = parseReviewWaiverRef(e.refs)!;
          return ref.pr === c.pr.number && ref.head === c.pr.head;
        });
        const previous = history.reduce<DecisionEntry | undefined>((latest, entry) =>
          !latest || parseReviewWaiverRef(entry.refs)!.gen > parseReviewWaiverRef(latest.refs)!.gen ? entry : latest, undefined);
        // A withdrawal or rejected signature closes this generation until a newer FAIL supersedes the one on the card.
        if (previous && (previous.status === 'open' || !newerThanCardFail(review.failAt ?? FAIL_AT_UNKNOWN, previous))) continue;
        const gen = previous ? parseReviewWaiverRef(previous.refs)!.gen + 1 : 0;
        const ref = reviewWaiverRef(c.pr.number, c.pr.head, gen);
        const ai = await draft(c.pr, review, rationale);
        const security = review.securityFindings;
        const opClasses = classifyFindings(review.mustFix, rationale, policy);
        const classes = opClasses.map((x, k) => x ?? ai.classes[k] ?? null);
        const batchYes = false;
        const url = ports.prUrl(c.pr.number);
        const lines = [
          ...security.slice(0, policy.card.maxFindings).map(s => `• [Security] ${collapse(s, policy.card.findingLines, policy.card.lineChars)}`),
          ...review.mustFix.slice(0, Math.max(0, policy.card.maxFindings - security.length)).map((f, i) => `• [${label(classes[i] ?? null)}] ${collapse(f, policy.card.findingLines, policy.card.lineChars)}`),
        ];
        const more = (security.length + review.mustFix.length) - lines.length;
        const body = [
          `PR #${c.pr.number} · head ${c.pr.head.slice(0, 12)}${c.reviewed === 'carried' ? ` (reviewed commit ${c.failHead.slice(0, 12)}, same changes)` : ''} · Failed review by ${review.reviewer}`,
          '', `Open findings (${security.length + review.mustFix.length})`, ...lines, ...(more > 0 ? [`• ${more} more in the details`] : []),
          '', `${ai.source === 'ai' ? '🤖 AI-proposed reason' : 'Summary'}: ${ai.reason}`,
          '', ...(url ? [`🔗 PR ${url}`, `🔗 diff ${url}/files`] : []), `🔗 Rationale ${rationale?.url ?? '(no rationale comment)'}`,
        ].join('\n');
        const detail = [
          `PR #${c.pr.number} «${c.pr.title}»`, `head ${c.pr.head}`, `diff ${ports.diffStats(c.pr) ?? '(unavailable)'}`,
          '', 'All findings', ...security.map(s => `- [Security] ${s}`), ...review.mustFix.map((f, i) => `- [${label(classes[i] ?? null)}] ${f}`),
          '', 'Why an automatic waiver was unavailable', ...j.reasons.map(r => `- ${r}`),
          '', `Rationale: ${rationale ? `${clause(rationale.text, policy.card.rationaleChars)} — ${rationale.author}` : '(없음)'}`,
          '', 'YES signs a waiver for this commit and requires a reason. NO returns the findings to the pull request owner. The card expires when the commit changes.',
        ].join('\n');
        try {
          const e = ports.ledger.raiseOnce({
            title: clause(`Security review · #${c.pr.number} ${c.pr.title}`, 80),
            // The existing private signing flow requires a reason on both choices.
            category: 'other',
            scqa: { s: clause(c.pr.title, 200), c: clause(j.reasons.join(' / '), 220) },
            options: [
              { key: 'a', label: '✅ YES · Sign waiver', consequence: `Sign a waiver for commit ${c.pr.head.slice(0, 12)}`, reasons: [...policy.card.yesReasons], defaultReason: ai.reason },
              { key: 'b', label: '❌ NO · Return for fixes', consequence: 'Return the reason and findings to the pull request owner', reasons: [...policy.card.noReasons] },
            ],
            recommendation: { option: 'b', why: 'Fix the security findings before landing' },
            raisedBy: { agent: policy.card.raisedBy },
            refs: [ref, 'class:security', `pr:${c.pr.number}`, `kind:${policy.card.kind}`, `tier:${policy.card.tier}`, CROWN_SIGN_PRIVATE_REF, CARD_V2_REF, `${CARD_BATCH_REF_PREFIX}${policy.card.batchGroup}`,
              ...(c.failHead !== c.pr.head ? [`${FAIL_HEAD_REF_PREFIX}${c.failHead}`] : []),
              `${FAIL_AT_REF_PREFIX}${review?.failAt ?? FAIL_AT_UNKNOWN}`,
              ...(ai.source === 'template' ? [REASON_TEMPLATE_REF] : [])],
            pendingQuestion: `${body}${CARD_DETAIL_MARKER}${detail}`,
          }, ref);
          // Answered or voided before, or already open: never a second card (or a second audit row) for one head ⊕ generation.
          if (e.status !== 'open' || cards.some(x => x.id === e.id)) continue;
          out.escalated.push({ pr: c.pr.number, head: c.pr.head, decision: e.id, reasons: j.reasons, batchYes });
          audit({ pr: c.pr.number, head: c.pr.head, actor: 'system', outcome: 'escalated', decision: e.id, reasons: j.reasons, batchYes, gen, aiDraft: ai.source === 'ai' ? ai.reason : null, reasonSource: ai.source, ...(ai.error ? { aiError: ai.error } : {}) });
          ports.cardStatus(e.id, `📨 카드 올림 ${kstClock(now)}`);
        } catch (err) {
          audit({ pr: c.pr.number, head: c.pr.head, actor: 'system', outcome: 'escalate-failed', why: String(err).slice(0, 200) });
        }
      }
      return ok({ escalated: out.escalated.length });
    },
    'review-waiver-digest': async () => {
      const today = kstDay(now);
      if (state.digestDay === today || kstHour(now) < policy.digest.hourKst) return ok({ digest: 'not-due' });
      const yesterday = kstDay(new Date(now.getTime() - 24 * 3600_000));
      // Every day since the last digest that went out (a stamp on day D covered up to D-1) — an outage across midnight loses nothing.
      const from = state.digestDay && state.digestDay < yesterday ? state.digestDay : yesterday;
      const rows = readAudit(ports.stateRoot, policy).filter(r => { const d = kstDay(new Date(r.at)); return r.outcome === 'auto-waived' && d >= from && d <= yesterday; });
      let sent = false;
      if (rows.length || policy.digest.sendWhenEmpty) {
        const lines = [`[리뷰 면제 위임 · 일일 요약 ${from === yesterday ? yesterday : `${from}~${yesterday}`} KST] 자동 면제 ${rows.length}건`,
          ...rows.map(r => `- #${r.pr} ${String(r.head).slice(0, 12)} ${String(r.title ?? '')} · ${r.actor} · 근거 ${String(r.rationale ?? '-')}`.slice(0, 300))];
        try { sent = await ports.digest(lines.join('\n'), policy.digest.kind); } catch { sent = false; }
        if (!sent) return ok({ digest: 'send-failed' }); // retried next tick (digestDay not stamped)
      }
      state.digestDay = today; dirty = true;
      save();
      out.digest = { sent, count: rows.length };
      return ok({ digest: sent ? 'sent' : 'empty', count: rows.length });
    },
  };
}

export interface RunReviewWaiverOptions { root?: string; graphPath?: string; policyPath?: string; runGraph?: typeof import('../graph-runner/runner.js').runGraph }

/** Run graphs/land/review-waiver.yaml once — serialized per land state root (a concurrent tick skips: status `locked`).
 *  An unreadable delegation file, or a delegation whose `at` is missing, waits fail-closed: zero cards, no waiver. */
export async function runReviewWaiver(ports: ReviewWaiverPorts, policy?: ReviewWaiverPolicy, opts: RunReviewWaiverOptions = {}): Promise<ReviewWaiverResult> {
  const out = emptyReviewWaiverResult();
  let use = policy;
  if (!use) {
    const loaded = tryLoadReviewWaiverPolicy(opts.policyPath);
    if (!loaded.ok) {
      out.status = 'waiting';
      out.waiting.push({ pr: 0, head: '', why: `fail-closed: ${loaded.why}` });
      return out;
    }
    use = loaded.policy;
  }
  const { acquireLockSync } = await import('../storage/file-lock.js');
  const lockPath = join(ports.stateRoot, dirname(use.statePath), 'review-waiver.lock');
  mkdirSync(dirname(lockPath), { recursive: true });
  let release: () => void;
  try { release = acquireLockSync(lockPath, { breakDeadHolder: true, maxTries: 1 }); } catch { out.status = 'locked'; return out; }
  try {
    const handlers = reviewWaiverHandlers(ports, use, out);
    const run = opts.runGraph ?? (await import('../graph-runner/runner.js')).runGraph;
    const state = await run(opts.graphPath ?? REVIEW_WAIVER_GRAPH, { quiet: true, input: { ask: 'review waiver delegation' },
      deps: { ...(opts.root ? { root: opts.root } : {}), inProcessHandlers: handlers } } as Parameters<typeof run>[1]);
    out.status = state.status; out.path = state.path;
    return out;
  } finally { release(); }
}

/** One line for the land tick report. */
export function reviewWaiverLine(r: ReviewWaiverResult): string {
  const ids = (xs: { pr: number }[]) => xs.map(w => `#${w.pr}`).join(',');
  const parts = [
    r.waived.length ? `auto-waived ${ids(r.waived)}` : '',
    r.repair.length ? `returned for repair ${ids(r.repair)}` : '',
    r.escalated.length ? `cards ${ids(r.escalated)}` : '',
    r.signed.length ? `crown signed ${ids(r.signed)}` : '',
    r.sentBack.length ? `sent back ${ids(r.sentBack)}` : '',
    r.voided.length ? `void ${ids(r.voided)}` : '',
    r.refused.length ? `signature refused ${ids(r.refused)}` : '',
    r.landed.length ? `landed ${ids(r.landed)}` : '',
    r.waiting.length ? `waiting ${r.waiting.length}${r.waiting.some(w => w.why.startsWith('fail-closed:')) ? ' (fail-closed)' : ''}` : '',
    r.digest ? `digest ${r.digest.count}` : '',
    r.status === 'locked' ? 'skipped (another tick holds the review-waiver lock)' : '',
  ].filter(Boolean);
  return parts.length ? `review-waiver: ${parts.join(' · ')}` : '';
}
