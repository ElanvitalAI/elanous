// REVIEW-FAIL-AUTO-CLASSIFY-DELEGATE (0.4.13 P0 · 대표 12-13 07:4x «terra 리뷰여도 문제없이 착지돼야 한다» · 07:5x «핵심이 아닌 terra
// 지적은 거절 · 골이 크면 쪼개기 · 코어와 엣지 분리» · 08:0x «보안 4종은 사전 관문이 아니다») — the one reader of
// graphs/policies/review-finding-triage.yaml (this file holds no markers, numbers or class names of its own).
//
// S: a terra FAIL was waived by the standing delegation only after a seat wrote a «[review-over-strict]» comment; fleet / capsule PRs
//    never write one, so their FAILs waited for an AI-drafted rationale (30 + 30 min, three judge visits) or for nothing.
// C: 대표's rule is fixed: only a defect that breaks the core blocks · edge · scope · proof · docs are rejected (no follow-up cell) ·
//    a big goal is split · security-4 is post-landing.
// A: triageFindings() — pure: each residual finding → one class by the ordered policy rules → `delegate` (no blocking class) ·
//    `repair` (core findings) · `split` (core work above the policy size). triageRationale() renders the delegate verdict as the
//    rationale the waiver judge accepts (one `[<class>]` line per finding, in review order).
// REVIEW-TRIAGE-DEFAULT-NOT-EDGE (0.4.15 P0 · 12-14 13:49 KST tick delegated #45735's five carried core findings and #46210's two
// races): ① an unmatched finding gets `default_class` — the loader refuses one that does not block · a FAIL blocked by unmatched
// findings remain blocking · ② a must carried from an earlier
// FAIL head (prefix marker, or the same claim as an earlier head's must) is `carry_over.class` unless its claim is a `keep` class ·
// ③ a rule with `beats_contract` (the core families) is decided before the contract's E / U lines.
// 세 얼굴: 관측 = the triage result rides on the audit row (class ⊕ rule per finding: `carry-over` · `<class>#<k>.<i>` · `default`) and
//          the waiver comment · 판단 근거 = the YAML ⊕ the review row ⊕ the contract lines ⊕ earlier FAIL heads' must · 수복과 인계 =
//          delegate → waiver · repair / split → the LAND-REPAIR cell naming the blocking findings only.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { security4Hits } from '../judge-butler/done-when.js';

export const REVIEW_TRIAGE_POLICY_FILE = resolve(import.meta.dir, '../../graphs/policies/review-finding-triage.yaml');
/** The rationale author of a triage verdict (never a person · never counted by pickRationale). */
export const TRIAGE_AUTHOR = 'review-triage';
export const TRIAGE_MARKER = '[review-triage:auto]';

export interface TriageRule {
  readonly cls: string; readonly markers: readonly RegExp[];
  /** The core family this rule names (concurrency · data-loss · …) · absent = a plain rule. */
  readonly family?: string;
  /** Decided before the contract's E / U lines (an E line sharing the words never turns this finding into an edge). */
  readonly beatsContract: boolean;
  /** A periphery rule that gives way when a core family (a `beatsContract` rule) also matches the finding. */
  readonly yieldsToFamilies: boolean;
}
export interface ReviewTriagePolicy {
  readonly enabled: boolean;
  readonly strip: readonly RegExp[];
  readonly unparsed: readonly RegExp[];
  readonly unparsedClass: string;
  readonly rules: readonly TriageRule[];
  readonly defaultClass: string;
  /** The class of a finding the contract decided (E / U ids only · closer to an E / U line). */
  readonly contractClass: string;
  /** A must carried from an earlier FAIL head → `cls` unless its claim falls to a `keep` class. */
  readonly carryOver: { readonly cls: string; readonly markers: readonly RegExp[]; readonly keep: readonly string[];
    /** A PR with an r1 evaluation: the class of a carried must that is no r1 core and whose r1 class blocks. */
    readonly r1NonCoreClass: string;
    /** REVIEW-TRIAGE-MONEY-FAMILY: a carried claim these words find (money · secrets · permissions · deletion · customers) is never
     *  passed by an r1 edge decision; the engine reads it as it would without the carry. */
    readonly r1EdgeGuard: readonly RegExp[] };
  readonly blocking: readonly string[];
  /** The blocking classes a seat's rationale comment may still answer (the rest goes to repair whatever the comments say). */
  readonly personMayAnswer: readonly string[];
  readonly split: { readonly maxCore: number; readonly maxFiles: number; readonly maxLines: number; readonly afterRounds: number };
  readonly contract: { readonly coreId: RegExp; readonly edgeId: RegExp; readonly minOverlap: number; readonly tokenMin: number };
  /** REVIEW-TRIAGE-CORE-LABEL-NOT-LOWERED: a must the reviewer labelled core (`markers` on the raw text) is `cls` — no periphery marker lowers it. */
  readonly reviewerCoreLabel: { readonly cls: string; readonly markers: readonly RegExp[] };
}
/** The cell's goal-contract@1 lines the PR delivers (core C claims · edge E cases ⊕ universe U events). */
export interface TriageContract { readonly core: readonly string[]; readonly edges: readonly string[] }

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const fail = (m: string): never => { throw new Error(`review-finding-triage policy: ${m}`); };
const res = (v: unknown, w: string): RegExp[] => {
  if (!Array.isArray(v) || v.some(x => typeof x !== 'string')) return fail(`${w} must be a list of regex strings`);
  return (v as string[]).map((s, i) => { try { return new RegExp(s, 'iu'); } catch (e) { return fail(`${w}[${i}] is no regex: ${String(e)}`); } });
};
const cls = (v: unknown, w: string): string => (typeof v === 'string' && /^[a-z][a-z-]*$/.test(v) ? v : fail(`${w} must be a lower-case class id`));
const nat = (o: Record<string, unknown>, k: string, w: string): number => (typeof o[k] === 'number' && Number.isInteger(o[k]) && (o[k] as number) >= 1 ? o[k] as number : fail(`${w}${k} must be an integer ≥ 1`));

export function parseReviewTriagePolicy(text: string): ReviewTriagePolicy {
  const p = parse(text) as unknown;
  if (!isObj(p)) return fail('not a mapping');
  if (typeof p.enabled !== 'boolean') fail('enabled must be true/false');
  if (!Array.isArray(p.rules) || !p.rules.length) fail('rules must be a non-empty list');
  const rules = (p.rules as unknown[]).map((r, i): TriageRule => {
    if (!isObj(r)) return fail(`rules[${i}] must be a mapping`);
    if (r.family !== undefined) cls(r.family, `rules[${i}].family`);
    if (r.beats_contract !== undefined && typeof r.beats_contract !== 'boolean') fail(`rules[${i}].beats_contract must be true/false`);
    if (r.yields_to_families !== undefined && typeof r.yields_to_families !== 'boolean') fail(`rules[${i}].yields_to_families must be true/false`);
    return { cls: cls(r.class, `rules[${i}].class`), markers: res(r.markers, `rules[${i}].markers`),
      ...(r.family !== undefined ? { family: r.family as string } : {}), beatsContract: r.beats_contract === true, yieldsToFamilies: r.yields_to_families === true };
  });
  const blocking = Array.isArray(p.blocking) ? (p.blocking as unknown[]).map((b, i) => cls(b, `blocking[${i}]`)) : fail('blocking must be a list');
  // 대표 12-13 08:0x: security-4 is post-landing — a policy that makes it block is refused at load.
  if (blocking.some(b => b.startsWith('security'))) fail('blocking must not hold a security class (security-4 is post-landing · 👑 12-07 21:5x)');
  // REVIEW-TRIAGE-DEFAULT-NOT-EDGE ①: only an explicit non-blocking rule may delegate a finding — an unmatched one always blocks.
  const defaultClass = cls(p.default_class, 'default_class');
  if (!blocking.includes(defaultClass)) fail(`default_class must be a blocking class (an unmatched finding is never delegated · got ${defaultClass})`);
  const unparsedClass = cls(p.unparsed_class, 'unparsed_class');
  if (!blocking.includes(unparsedClass)) fail('unparsed_class must be a blocking class (an unreadable finding is never delegated)');
  if (rules.some(r => r.beatsContract && !blocking.includes(r.cls))) fail('beats_contract is only for a blocking class (a core family)');
  if (rules.some(r => r.yieldsToFamilies && blocking.includes(r.cls))) fail('yields_to_families is only for a non-blocking class');
  const personMayAnswer = Array.isArray(p.person_may_answer) ? (p.person_may_answer as unknown[]).map((k, i) => cls(k, `person_may_answer[${i}]`)) : fail('person_may_answer must be a list');
  if (personMayAnswer.some(k => !blocking.includes(k) || rules.some(r => r.beatsContract && r.cls === k))) fail('person_may_answer must hold only blocking classes no core family uses');
  const co = isObj(p.carry_over) ? p.carry_over : fail('carry_over section missing');
  const carryOver = { cls: cls(co.class, 'carry_over.class'), markers: res(co.markers ?? [], 'carry_over.markers'),
    keep: Array.isArray(co.keep) ? (co.keep as unknown[]).map((k, i) => cls(k, `carry_over.keep[${i}]`)) : fail('carry_over.keep must be a list'),
    r1NonCoreClass: cls(co.r1_non_core_class, 'carry_over.r1_non_core_class'), r1EdgeGuard: res(co.r1_edge_guard ?? [], 'carry_over.r1_edge_guard') };
  if (blocking.includes(carryOver.r1NonCoreClass)) fail('carry_over.r1_non_core_class must be a non-blocking class (a rejected r1 edge never blocks again)');
  if (!blocking.includes(carryOver.cls)) fail('carry_over.class must be a blocking class');
  if (carryOver.keep.some(k => blocking.includes(k))) fail('carry_over.keep must hold only non-blocking classes');
  const rl = isObj(p.reviewer_core_label) ? p.reviewer_core_label : fail('reviewer_core_label section missing (fail closed · #47446)');
  const reviewerCoreLabel = { cls: cls(rl.class, 'reviewer_core_label.class'), markers: res(rl.markers, 'reviewer_core_label.markers') };
  if (!blocking.includes(reviewerCoreLabel.cls)) fail('reviewer_core_label.class must be a blocking class (a reviewer core must is never delegated by a marker)');
  if (!reviewerCoreLabel.markers.length) fail('reviewer_core_label.markers must be non-empty');
  const split = isObj(p.split) ? p.split : fail('split section missing');
  const contract = isObj(p.contract) ? p.contract : fail('contract section missing');
  return {
    enabled: p.enabled as boolean,
    strip: res(p.strip ?? [], 'strip').map(r => new RegExp(r.source, 'ius')),
    unparsed: res(p.unparsed ?? [], 'unparsed'), unparsedClass,
    rules, defaultClass, contractClass: cls(p.contract_class, 'contract_class'), carryOver, blocking, personMayAnswer,
    split: { maxCore: nat(split, 'max_core', 'split.'), maxFiles: nat(split, 'max_files', 'split.'), maxLines: nat(split, 'max_lines', 'split.'), afterRounds: nat(split, 'after_rounds', 'split.') },
    contract: { coreId: res([contract.core_id], 'contract.core_id')[0]!, edgeId: res([contract.edge_id], 'contract.edge_id')[0]!,
      minOverlap: nat(contract, 'min_overlap', 'contract.'), tokenMin: nat(contract, 'token_min', 'contract.') },
    reviewerCoreLabel,
  };
}

export function loadReviewTriagePolicy(path = process.env.ELANOUS_REVIEW_TRIAGE_POLICY ?? REVIEW_TRIAGE_POLICY_FILE): ReviewTriagePolicy {
  return parseReviewTriagePolicy(readFileSync(path, 'utf8'));
}
/** null = unreadable / invalid (the judge then keeps the comment path — never a silent waiver). */
export function tryLoadReviewTriagePolicy(path?: string): ReviewTriagePolicy | null {
  try { return loadReviewTriagePolicy(path); } catch { return null; }
}

export interface TriageInput {
  /** The residual (core-labelled) findings of the FAIL, in review order (ReviewFact.mustFix). */
  readonly findings: readonly string[];
  /** The PR's own size («N files changed, A insertions(+), D deletions(-)») · null = unmeasured (no size split). */
  readonly size?: { readonly files: number; readonly lines: number } | null;
  /** FAIL review rounds of this PR so far (every head · this one included) · absent = 1. */
  readonly failRounds?: number;
  /** The cell's contract lines · null / absent = no contract (the marker rules alone). */
  readonly contract?: TriageContract | null;
  /** REVIEW-TRIAGE-DEFAULT-NOT-EDGE ②: the must of the PR's earlier FAIL heads ⊕ the one sameFinding rule (review-inter-round.yaml) —
   *  a finding that is the same claim as one of them is carried (a full re-review repeats the claim without the prefix). */
  readonly prior?: { readonly must: readonly string[]; readonly same: (a: string, b: string) => boolean } | null;
  /** OP 12-14 20:5x: the PR's r1 evaluation (hand door) — a carried must is core only when it is an r1 core · null = no r1 (old rule). */
  readonly r1?: TriageR1 | null;
  /** R1-EDGE-JUDGEMENT-HONORED: the reviewer seat's (Night Shepherd / OP) r1 classification row, read before the engine's class
   *  labels. Absent / null = no reviewer row (an engine core stands). Applied only when `reviewerHead` is this row's head. */
  readonly reviewer?: ReviewerClassification | null;
  /** The FAIL head the reviewer row must name. Absent = the row's own head (a caller that already matched it). */
  readonly reviewerHead?: string;
}
/** The PR's r1 evaluation as the triage reads it: is a claim an r1 core · the r1 class of an r1 edge with the same claim (null = none). */
export interface TriageR1 { readonly isCore: (text: string) => boolean; readonly edgeCls: (text: string) => string | null }
export interface TriageFinding { readonly text: string; readonly cls: string; readonly rule: string;
  /** The reviewer row this finding was lowered from an engine core by (`reviewer-edge:<head12>`) · absent = the engine label stands. */
  readonly reviewerRow?: string }
/** One line of the reviewer seat's r1 classification for this head (Night Shepherd / OP). `delegable` is edge · proof-request ·
 *  design-preference · over-strict. Lowering an engine core to one of those needs a non-empty `reason` on THAT finding. */
export interface ReviewerClassLine { readonly cls: string; readonly reason?: string }
export interface ReviewerClassification {
  /** The PR head this row classifies. A row for an older head is not applied to a newer diff. */
  readonly head: string;
  /** Who wrote the row. Only the reviewer seat (`OP` · `CLAUDE-OP` · `NIGHT-SHEPHERD`) counts — any other writer is no row. */
  readonly by: string;
  /** One entry per residual finding, in review order. */
  readonly lines: readonly ReviewerClassLine[];
}
/** Seats whose r1 classification row the delegation verdict reads before the engine label. */
export const REVIEWER_SEATS = ['OP', 'CLAUDE-OP', 'NIGHT-SHEPHERD'] as const;
/** Classes a reviewer reason line may lower an engine core to. A reviewer `core` (or any other class) never lowers it. */
export const REVIEWER_DELEGABLE = ['edge', 'proof-request', 'design-preference', 'over-strict'] as const;

/** The reviewer row for `head`, or null when it is missing, for another head, or not written by the reviewer seat. */
export function reviewerRowFor(row: ReviewerClassification | null | undefined, head: string): ReviewerClassification | null {
  if (!row) return null;
  const by = row.by.trim().toUpperCase();
  if (!(REVIEWER_SEATS as readonly string[]).includes(by)) return null;
  const want = head.trim().toLowerCase();
  const got = row.head.trim().toLowerCase();
  if (!want || !got || !(want.startsWith(got) || got.startsWith(want))) return null;
  return row;
}
export interface Triage {
  readonly verdict: 'delegate' | 'repair' | 'split';
  readonly findings: readonly TriageFinding[];
  readonly counts: Readonly<Record<string, number>>;
  /** The blocking findings (verdict repair / split). */
  readonly blocking: readonly TriageFinding[];
  readonly summary: string;
}

/** Words of a text (backtick names ⊕ letters/digits runs of at least `min` characters · lower-case). */
export function contractTokens(text: string, min: number): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(/`([^`]+)`/gu)) out.add(m[1]!.toLowerCase());
  for (const m of text.toLowerCase().matchAll(/[\p{L}\p{N}_.-]+/gu)) if (Array.from(m[0]).length >= min) out.add(m[0].replace(/^[.-]+|[.-]+$/g, ''));
  return out;
}
const overlap = (a: Set<string>, line: string, min: number): number => { let n = 0; for (const t of contractTokens(line, min)) if (a.has(t)) n++; return n; };

/** REVIEW-TRIAGE-CORE-LABEL-NOT-LOWERED: the reviewer labelled this must core — on the raw text, or after a carry prefix
 *  («앞 지적(직전 head must #N): [core …] …» · #47468 r1: a re-raised core must keeps its label). */
export function coreLabelled(raw: string, policy: ReviewTriagePolicy): boolean {
  let bare = raw;
  for (const m of policy.carryOver.markers) bare = bare.replace(m, '');
  bare = bare.replace(/^[\s:：-]+/u, '');
  return policy.reviewerCoreLabel.markers.some(m => m.test(raw) || m.test(bare));
}

/** One finding → its class and the rule that decided, in this order: `unparsed` · the first matching rule when it `beats_contract`
 *  (a core family) or is a security class · `carry-over` (a carried must whose claim is no `keep` class) · `contract-edge` /
 *  `contract-edge-line` (대표 12-13 «코어 C 줄의 정합성을 깨면 must · 엣지·범위 밖은 거절» — a finding outside the families closer to an
 *  E / U line than to every C claim) · the first matching rule `<class>#<rule>.<marker>` · `default` (blocks). `carried` = the
 *  caller found the same claim among an earlier FAIL head's must (the prefix marker is read here). */
/*  REVIEW-TRIAGE-CORE-LABEL-NOT-LOWERED (OP 12-17 · #47468 r1 ⊕ neon): whether a must is core is read from the structured review
 *  fields first — the r1 evaluation's core list (`r1.isCore` · the saved review's r1Eval.core) — and the reviewer's text label
 *  (`[core …]` anywhere in the text) is the auxiliary, one-way fail-closed reading. `inheritedCore` = the caller found the same claim
 *  among an earlier FAIL head's must that was core (labelled) — a carried finding keeps the original's core-ness unless r1 rejected
 *  it as an edge; a current core label always blocks even when r1 rejected the claim. */
export function classifyFinding(raw: string, policy: ReviewTriagePolicy, contract?: TriageContract | null, carried = false, r1?: TriageR1 | null, inheritedCore = false): TriageFinding {
  let text = raw;
  for (const s of policy.strip) text = text.replace(s, '');
  text = text.trim();
  if (policy.unparsed.some(r => r.test(text))) return { text: raw, cls: policy.unparsedClass, rule: 'unparsed' };
  // OP 12-14 20:5x ⊕ 대표 19:0x: with an r1 evaluation a carried must is core only as an r1 core · any other follows r1 (never blocks).
  if (r1 && (carried || policy.carryOver.markers.some(m => m.test(raw)))) {
    if (r1.isCore(raw)) return { text: raw, cls: policy.carryOver.cls, rule: 'carry-r1-core' };
    const was = r1.edgeCls(raw);
    // A current core label blocks even when r1 rejected the claim; unlabelled inherited claims retain the r1 guard.
    if (coreLabelled(raw, policy) || (!was && inheritedCore)) return { text: raw, cls: policy.reviewerCoreLabel.cls, rule: coreLabelled(raw, policy) ? 'reviewer-core-label' : 'carry-inherited-core' };
    return { text: raw, cls: was && !policy.blocking.includes(was) ? was : policy.carryOver.r1NonCoreClass, rule: 'carry-r1-edge' };
  }
  let hit: { cls: string; rule: string; first: TriageRule } | null = null;
  for (const [k, r] of policy.rules.entries()) {
    const i = r.markers.findIndex(m => m.test(text));
    if (i >= 0) { hit = { cls: r.cls, rule: `${r.cls}#${k}.${i}`, first: r }; break; }
  }
  // a periphery rule that yields: a core family matching the same finding decides instead.
  if (hit?.first.yieldsToFamilies) {
    for (const [k, r] of policy.rules.entries()) {
      const i = r.beatsContract ? r.markers.findIndex(m => m.test(text)) : -1;
      if (i >= 0) { hit = { cls: r.cls, rule: `${r.cls}#${k}.${i}`, first: r }; break; }
    }
  }
  // ③ a core family (or a security class — post-landing, never turned into a contract edge) is decided before the contract lines.
  if (hit && (hit.first.beatsContract || hit.cls.startsWith('security'))) return { text: raw, cls: hit.cls, rule: hit.rule };
  // REVIEW-TRIAGE-CORE-LABEL-NOT-LOWERED (#47446): the reviewer labelled this must core — no periphery marker («주석» · «로그» …),
  // contract line or carry rule below lowers it (a security class above keeps its post-landing path · a reviewer-seat row may still lower it).
  // Structured first (r1 core), then the inherited core of a carried claim, then the text label (anywhere) — none of them is lowered.
  if (r1?.isCore(raw)) return { text: raw, cls: policy.reviewerCoreLabel.cls, rule: 'r1-core' };
  if (inheritedCore) return { text: raw, cls: policy.reviewerCoreLabel.cls, rule: 'carry-inherited-core' };
  if (coreLabelled(raw, policy)) return { text: raw, cls: policy.reviewerCoreLabel.cls, rule: 'reviewer-core-label' };
  // ② the reviewer re-raised an earlier head's must: it was not fixed — neither the contract nor the default may delegate it.
  if ((carried || policy.carryOver.markers.some(m => m.test(raw))) && !(hit && policy.carryOver.keep.includes(hit.cls))) {
    return { text: raw, cls: policy.carryOver.cls, rule: hit ? `carry-over(${hit.rule})` : 'carry-over' };
  }
  // goal-contract@1: a finding that names only edge / universe lines (E1 · U1) and no core line (C1) is no core defect.
  if (policy.contract.edgeId.test(text) && !policy.contract.coreId.test(text)) return { text: raw, cls: policy.contractClass, rule: 'contract-edge' };
  if (contract && !policy.contract.coreId.test(text)) {
    const words = contractTokens(text, policy.contract.tokenMin);
    const best = (lines: readonly string[]) => lines.reduce((m, l) => Math.max(m, overlap(words, l, policy.contract.tokenMin)), 0);
    const c = best(contract.core); const e = best(contract.edges);
    if (e >= policy.contract.minOverlap && e > c) return { text: raw, cls: policy.contractClass, rule: 'contract-edge-line' };
  }
  if (hit) return { text: raw, cls: hit.cls, rule: hit.rule };
  // ① no rule named it: it blocks (default_class is a blocking class — the loader refuses any other).
  return { text: raw, cls: policy.defaultClass, rule: 'default' };
}

/** «3 files changed, 72 insertions(+), 3 deletions(-)» (git --shortstat) → files ⊕ changed lines · null = unreadable. */
export function parseShortstat(s: string | null | undefined): { files: number; lines: number } | null {
  if (!s) return null;
  const files = /(\d+)\s+files?\s+changed/.exec(s);
  if (!files) return null;
  const ins = /(\d+)\s+insertions?/.exec(s); const del = /(\d+)\s+deletions?/.exec(s);
  return { files: Number(files[1]), lines: Number(ins?.[1] ?? 0) + Number(del?.[1] ?? 0) };
}

/** A finding that names a file the security-4 table matches (secret · authz · exec-approval · data-loss paths). */
function namesSecurity4File(text: string): boolean {
  const paths = text.match(/[A-Za-z0-9_.@-]+(?:\/[A-Za-z0-9_.@-]+)+\.[A-Za-z0-9]{1,6}/g) ?? [];
  return paths.length > 0 && security4Hits(paths).length > 0;
}

export function triageFindings(i: TriageInput, policy: ReviewTriagePolicy): Triage {
  const prior = i.prior;
  // The reviewer row is bound first. A line with a reason is the class; the engine label is read only for a finding the row
  // does not lower (no row, no reason, a reviewer core, or a row that is not this head's).
  const honored = reviewerRowFor(i.reviewer, i.reviewerHead ?? i.reviewer?.head ?? '');
  const first = i.findings.map((finding, k) => {
    const line = honored?.lines[k];
    const lowered = line?.cls.trim().toLowerCase() ?? '';
    const reason = line?.reason?.trim() ?? '';
    const carriedFrom = prior ? prior.must.filter(p => prior.same(p, finding)) : [];
    // a carried claim inherits the core-ness of the earlier head's must it repeats (labelled there · OP 12-17 #47468 r1).
    const engine = classifyFinding(finding, policy, i.contract, carriedFrom.length > 0, i.r1, carriedFrom.some(p => coreLabelled(p, policy)));
    // A saved r1 edge decision for this repeated claim outranks a later [core] label in the real triage tick
    // (대표 12-14 19:0x «r1 에서 리젝한 엣지는 다시 막지 않음» · review-finding-triage.yaml).
    const r1Edge = i.r1 && carriedFrom.length > 0 ? i.r1.edgeCls(finding) : null;
    // R1-EDGE-KEEPS-SECURITY-AND-CORE-FAMILIES (DIRECTOR 12-30): the rule passes the rejected claim itself, never its class. What the
    // engine reads in the claim without any carry decides first: a security class keeps its post-landing path (never becomes an edge),
    // a core family (beats_contract) stays core, and a claim that names a security-4 file is not passed by the r1 edge.
    const base = classifyFinding(finding, policy, i.contract);
    const at = /#(\d+)\.\d+$/.exec(base.rule);
    const family = at ? policy.rules[Number(at[1])]?.beatsContract === true : false;
    // REVIEW-TRIAGE-MONEY-FAMILY (DIRECTOR 12-30): a claim about money · secrets · permissions · deletion · customers is not passed
    // either (carry_over.r1_edge_guard in review-finding-triage.yaml).
    const guarded = base.cls.startsWith('security') || family || namesSecurity4File(finding) || policy.carryOver.r1EdgeGuard.some(r => r.test(finding));
    const classified = guarded
      ? (base.cls.startsWith('security') || family || engine.rule === 'carry-r1-edge' ? base : engine)
      : r1Edge && !policy.blocking.includes(r1Edge)
        ? { text: finding, cls: r1Edge, rule: 'carry-r1-edge' }
        : engine;
    // Reviewer line first, then the engine label. A reason lowers an engine core only. A security class stays on its own path.
    if (honored && line && reason && (REVIEWER_DELEGABLE as readonly string[]).includes(lowered)
      && classified.rule !== 'unparsed' && policy.blocking.includes(classified.cls) && !classified.cls.startsWith('security')) {
      return { text: finding, cls: lowered, rule: `reviewer-edge:${honored.head.slice(0, 12)}`, reviewerRow: honored.head.slice(0, 12) };
    }
    return classified;
  });
  const findings = first;
  const counts: Record<string, number> = {};
  for (const f of findings) counts[f.cls] = (counts[f.cls] ?? 0) + 1;
  const blocking = findings.filter(f => policy.blocking.includes(f.cls));
  const big = !!blocking.length && (blocking.length > policy.split.maxCore
    || (!!i.size && (i.size.files > policy.split.maxFiles || i.size.lines > policy.split.maxLines))
    // 대표 12-13 «리뷰 라운드가 반복되면 기능 목표 자체를 코어/엣지로 나눠라»: no third round on the same goal.
    || (i.failRounds ?? 1) >= policy.split.afterRounds);
  const verdict = !blocking.length ? 'delegate' : big ? 'split' : 'repair';
  const summary = `${verdict} · ${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(' · ') || 'no findings'}`;
  return { verdict, findings, counts, blocking, summary };
}



/** #46224 terra r1 #3: the blocking findings no seat rationale may answer (classes outside `person_may_answer`) — a FAIL with any of
 *  them goes to repair whatever the comments say. */
export function hardBlocking(t: Triage, policy: ReviewTriagePolicy): TriageFinding[] {
  return t.blocking.filter(f => !policy.personMayAnswer.includes(f.cls));
}

/** The delegate verdict as the waiver rationale: one `[<class>]` line per finding, in review order (classifyFindings reads it). */
export function triageRationale(t: Triage, delegationId: string, at: string): { at: string; author: string; text: string } {
  const lines = t.findings.map((f, k) => `${k + 1}. [${f.cls}] ${f.text.replace(/\s+/g, ' ').slice(0, 160)}`);
  return { at, author: TRIAGE_AUTHOR, text: [`[review-over-strict] ${TRIAGE_MARKER} no core defect in the residual review findings (${t.summary}) · DELEGATION:${delegationId}`, ...lines].join('\n') };
}

/** The repair reasons of a core / split verdict (only the blocking findings are named, each with its class · an `unclassified` one
 *  matched no rule: fix it, or a seat answers it with a «[review-over-strict]» rationale comment). */
export function triageRepairReasons(t: Triage): string[] {
  const by = [...new Set(t.blocking.map(f => f.cls))].map(c => `${c} ${t.blocking.filter(f => f.cls === c).length}`).join(' · ');
  const head = t.verdict === 'split'
    ? `Core defects (${t.blocking.length}: ${by}) — fix the core only in this PR · split the rest into new cells (no further review round on the whole goal)`
    : `Core defects (${t.blocking.length}: ${by}) block the landing`;
  return [head, ...t.blocking.map(f => `${f.cls}: ${f.text}`)];
}
