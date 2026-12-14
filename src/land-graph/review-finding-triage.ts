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
// 세 얼굴: 관측 = the triage result rides on the audit row and the waiver comment · 판단 근거 = the YAML ⊕ the review row ⊕ the
//          contract lines · 수복과 인계 = delegate → waiver · repair / split → the LAND-REPAIR cell with the core findings only.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';

export const REVIEW_TRIAGE_POLICY_FILE = resolve(import.meta.dir, '../../graphs/policies/review-finding-triage.yaml');
/** The rationale author of a triage verdict (never a person · never counted by pickRationale). */
export const TRIAGE_AUTHOR = 'review-triage';
export const TRIAGE_MARKER = '[review-triage:auto]';

export interface TriageRule { readonly cls: string; readonly markers: readonly RegExp[] }
export interface ReviewTriagePolicy {
  readonly enabled: boolean;
  readonly strip: readonly RegExp[];
  readonly unparsed: readonly RegExp[];
  readonly rules: readonly TriageRule[];
  readonly defaultClass: string;
  readonly blocking: readonly string[];
  readonly split: { readonly maxCore: number; readonly maxFiles: number; readonly maxLines: number; readonly afterRounds: number };
  readonly contract: { readonly coreId: RegExp; readonly edgeId: RegExp; readonly minOverlap: number; readonly tokenMin: number };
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
    return { cls: cls(r.class, `rules[${i}].class`), markers: res(r.markers, `rules[${i}].markers`) };
  });
  const blocking = Array.isArray(p.blocking) ? (p.blocking as unknown[]).map((b, i) => cls(b, `blocking[${i}]`)) : fail('blocking must be a list');
  // 대표 12-13 08:0x: security-4 is post-landing — a policy that makes it block is refused at load.
  if (blocking.some(b => b.startsWith('security'))) fail('blocking must not hold a security class (security-4 is post-landing · 👑 12-07 21:5x)');
  const split = isObj(p.split) ? p.split : fail('split section missing');
  const contract = isObj(p.contract) ? p.contract : fail('contract section missing');
  return {
    enabled: p.enabled as boolean,
    strip: res(p.strip ?? [], 'strip').map(r => new RegExp(r.source, 'ius')),
    unparsed: res(p.unparsed ?? [], 'unparsed'),
    rules, defaultClass: cls(p.default_class, 'default_class'), blocking,
    split: { maxCore: nat(split, 'max_core', 'split.'), maxFiles: nat(split, 'max_files', 'split.'), maxLines: nat(split, 'max_lines', 'split.'), afterRounds: nat(split, 'after_rounds', 'split.') },
    contract: { coreId: res([contract.core_id], 'contract.core_id')[0]!, edgeId: res([contract.edge_id], 'contract.edge_id')[0]!,
      minOverlap: nat(contract, 'min_overlap', 'contract.'), tokenMin: nat(contract, 'token_min', 'contract.') },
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
}
export interface TriageFinding { readonly text: string; readonly cls: string; readonly rule: string }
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

/** One finding → its class and the rule that decided (`unparsed` · `contract-edge` · `contract-edge-line` · `<class>#<rule>.<marker>` ·
 *  `default`). With the cell's contract: a finding closer to an edge / universe line than to every core claim is edge (대표 12-13
 *  «코어 C 줄의 정합성을 깨면 must · 엣지·범위 밖은 거절»). */
export function classifyFinding(raw: string, policy: ReviewTriagePolicy, contract?: TriageContract | null): TriageFinding {
  let text = raw;
  for (const s of policy.strip) text = text.replace(s, '');
  text = text.trim();
  if (policy.unparsed.some(r => r.test(text))) return { text: raw, cls: policy.defaultClass, rule: 'unparsed' };
  // goal-contract@1: a finding that names only edge / universe lines (E1 · U1) and no core line (C1) is no core defect.
  if (policy.contract.edgeId.test(text) && !policy.contract.coreId.test(text)) {
    const sec = policy.rules.find(r => r.cls.startsWith('security') && r.markers.some(m => m.test(text)));
    if (!sec) return { text: raw, cls: policy.defaultClass, rule: 'contract-edge' };
  }
  const security = policy.rules.find(r => r.cls.startsWith('security') && r.markers.some(m => m.test(text)));
  if (contract && !security && !policy.contract.coreId.test(text)) {
    const words = contractTokens(text, policy.contract.tokenMin);
    const best = (lines: readonly string[]) => lines.reduce((m, l) => Math.max(m, overlap(words, l, policy.contract.tokenMin)), 0);
    const c = best(contract.core); const e = best(contract.edges);
    if (e >= policy.contract.minOverlap && e > c) return { text: raw, cls: policy.defaultClass, rule: 'contract-edge-line' };
  }
  for (const [k, r] of policy.rules.entries()) {
    const i = r.markers.findIndex(m => m.test(text));
    if (i >= 0) return { text: raw, cls: r.cls, rule: `${r.cls}#${k}.${i}` };
  }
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

export function triageFindings(i: TriageInput, policy: ReviewTriagePolicy): Triage {
  const findings = i.findings.map(f => classifyFinding(f, policy, i.contract));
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

/** The delegate verdict as the waiver rationale: one `[<class>]` line per finding, in review order (classifyFindings reads it). */
export function triageRationale(t: Triage, delegationId: string, at: string): { at: string; author: string; text: string } {
  const lines = t.findings.map((f, k) => `${k + 1}. [${f.cls}] ${f.text.replace(/\s+/g, ' ').slice(0, 160)}`);
  return { at, author: TRIAGE_AUTHOR, text: [`[review-over-strict] ${TRIAGE_MARKER} no core defect in the residual review findings (${t.summary}) · DELEGATION:${delegationId}`, ...lines].join('\n') };
}

/** The repair reasons of a core / split verdict (only the blocking findings are named). */
export function triageRepairReasons(t: Triage): string[] {
  const head = t.verdict === 'split'
    ? `Core defects (${t.blocking.length}) — fix the core only in this PR · split the rest into new cells (no further review round on the whole goal)`
    : `Core defects (${t.blocking.length}) block the landing`;
  return [head, ...t.blocking.map(f => `core: ${f.text.replace(/\s+/g, ' ').slice(0, 200)}`)];
}
