// kit/review-loop/inter-round — REVIEW-INTER-ROUND-TRIAGE (0.4.10 P0 · owner REVIEW-LOOP). What happens BETWEEN review rounds.
// From round 2, compare a round with the previous one (no LLM): new · resolved · repeated findings · diff growth · reviewer drift ·
// main movement on the PR files; class every finding (core · edge · scope · over-strict · security4 · stale); end the round in exactly
// one verdict (continue · split · prove · delegate · brain-swap · reroll · security-only) written as a prescription row (actor ·
// door · due · verify). Reaching the review round cap executes this verdict instead of only refusing admission.
//
// 세 얼굴: 관측 = the PR's saved review rounds ⊕ triage rejections ⊕ main commits on the PR files (passed in by the caller) /
//          판단 근거 = graphs/policies/review-inter-round.yaml (every number and every pattern) /
//          수복과 인계 = the prescription row — its actor runs the door before `due`; `verify` closes it.
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { isLandGateWaiver } from './land-gate-waiver.js';

export const REVIEW_INTER_ROUND_POLICY_FILE = resolve(import.meta.dir, '../../../graphs/policies/review-inter-round.yaml');

export const FINDING_CLASSES = ['core', 'edge', 'scope', 'over-strict', 'security4', 'stale'] as const;
export type FindingClass = typeof FINDING_CLASSES[number];
export const ROUND_VERDICTS = ['continue', 'split', 'prove', 'delegate', 'brain-swap', 'reroll', 'security-only'] as const;
export type RoundVerdict = typeof ROUND_VERDICTS[number];
type Classed = Exclude<FindingClass, 'core'>;

export interface Prescription { readonly actor: string; readonly door: string; readonly dueMin: number; readonly verify: string }
export interface InterRoundPolicy {
  readonly fromRound: number;
  readonly sameOverlap: number;
  readonly tokenMin: number;
  readonly diffGrowthRatio: number;
  readonly classOrder: readonly Classed[];
  readonly patterns: Readonly<Record<Exclude<Classed, 'security4'>, readonly RegExp[]>>;
  readonly security4: Readonly<Record<string, readonly RegExp[]>>;
  readonly contradiction?: Readonly<Record<'retain' | 'remove' | 'above' | 'below', readonly RegExp[]>>;
  readonly proofDemand: readonly RegExp[];
  readonly verdictOrder: readonly RoundVerdict[];
  readonly brainSwapSameCoreRounds: number;
  readonly rerollMainTouchPerFile: number;
  readonly rerollGrowthRounds: number;
  readonly splitShare: number;
  readonly splitFiles: number;
  readonly splitNewRounds: number;
  readonly prescriptions: Readonly<Record<RoundVerdict, Prescription>>;
  /** REVIEW-DELTA-FROM-R2: a saved review of an older head makes every later model round a delta verdict (`delta_from_r2` ·
   *  absent/false = the old full-review doors · the revert switch). */
  readonly headRetryMs: number;
  /** REVIEW-PR-FACTS-ONCE: how old the PR facts sent along with a review may be (absent = 0: the review asks by itself). */
  readonly handedViewMaxAgeMs: number;
  readonly deltaFromR2: boolean;
  /** REVIEW-MUSTFIX-INFLATION: the prior-must list of a delta round (`delta_prior` · absent = undefined = the old behaviour). */
  readonly deltaPrior?: DeltaPriorPolicy;
}

export interface DeltaPriorPolicy {
  /** Rows shown to the reviewer per delta round; security-4 rows are always shown. */
  readonly maxFindings: number;
  /** A partly judged delta round is a verdict (unjudged non-security priors carry); false = all-or-fail. */
  readonly partialAssessment: boolean;
}

const num = (v: unknown, k: string): number => {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`review-inter-round: ${k} must be a number`);
  return v;
};
const res = (v: unknown, k: string): RegExp[] => {
  if (!Array.isArray(v) || !v.every(p => typeof p === 'string')) throw new Error(`review-inter-round: ${k} must be a list of patterns`);
  return v.map(p => new RegExp(p, 'iu'));
};

export function parseInterRoundPolicy(text: string): InterRoundPolicy {
  const doc = parse(text) as Record<string, any>;
  if (doc?.version !== 1) throw new Error('review-inter-round: version must be 1');
  const c = doc.classes ?? {};
  const v = doc.verdict ?? {};
  const classOrder = c.order as Classed[];
  if (!Array.isArray(classOrder) || classOrder.some(k => !FINDING_CLASSES.includes(k) || k === ('core' as string)))
    throw new Error('review-inter-round: classes.order lists edge · scope · over-strict · security4 · stale');
  const verdictOrder = v.order as RoundVerdict[];
  if (!Array.isArray(verdictOrder) || verdictOrder.length !== ROUND_VERDICTS.length || !ROUND_VERDICTS.every(x => verdictOrder.includes(x)))
    throw new Error('review-inter-round: verdict.order lists every verdict once');
  const prescriptions = {} as Record<RoundVerdict, Prescription>;
  for (const k of ROUND_VERDICTS) {
    const p = doc.prescriptions?.[k];
    if (!p || typeof p.actor !== 'string' || typeof p.door !== 'string' || typeof p.verify !== 'string')
      throw new Error(`review-inter-round: prescriptions.${k} needs actor · door · due_min · verify`);
    prescriptions[k] = { actor: p.actor, door: p.door, dueMin: num(p.due_min, `prescriptions.${k}.due_min`), verify: p.verify };
  }
  const security4: Record<string, RegExp[]> = {};
  for (const [k, list] of Object.entries(c.security4 ?? {})) security4[k] = res(list, `classes.security4.${k}`);
  if (!Object.keys(security4).length) throw new Error('review-inter-round: classes.security4 is empty');
  return {
    fromRound: num(doc.from_round, 'from_round'),
    sameOverlap: num(doc.facts?.same_overlap, 'facts.same_overlap'),
    tokenMin: num(doc.facts?.token_min, 'facts.token_min'),
    diffGrowthRatio: num(doc.facts?.diff_growth_ratio, 'facts.diff_growth_ratio'),
    classOrder,
    patterns: { stale: res(c.stale, 'classes.stale'), 'over-strict': res(c['over-strict'], 'classes.over-strict'),
      scope: res(c.scope, 'classes.scope'), edge: res(c.edge, 'classes.edge') },
    security4,
    contradiction: { retain: res(c.contradiction?.retain ?? [], 'classes.contradiction.retain'), remove: res(c.contradiction?.remove ?? [], 'classes.contradiction.remove'),
      above: res(c.contradiction?.above ?? [], 'classes.contradiction.above'), below: res(c.contradiction?.below ?? [], 'classes.contradiction.below') },
    proofDemand: res(c.proof_demand, 'classes.proof_demand'),
    verdictOrder,
    brainSwapSameCoreRounds: num(v.brain_swap_same_core_rounds, 'verdict.brain_swap_same_core_rounds'),
    rerollMainTouchPerFile: num(v.reroll_main_touch_per_file, 'verdict.reroll_main_touch_per_file'),
    rerollGrowthRounds: num(v.reroll_growth_rounds, 'verdict.reroll_growth_rounds'),
    splitShare: num(v.split_share, 'verdict.split_share'),
    splitFiles: num(v.split_files, 'verdict.split_files'),
    splitNewRounds: num(v.split_new_rounds, 'verdict.split_new_rounds'),
    prescriptions,
    headRetryMs: Math.min(5000, Math.max(0, Number(doc.head_retry_ms) || 0)),
    handedViewMaxAgeMs: Math.min(60, Math.max(0, Number(doc.handed_view_max_age_min) || 0)) * 60_000,
    deltaFromR2: doc.delta_from_r2 === true,
    ...(doc.delta_prior ? { deltaPrior: {
      maxFindings: (() => { const n = num(doc.delta_prior.max_findings, 'delta_prior.max_findings');
        if (!Number.isInteger(n) || n < 1) throw new Error('review-inter-round: delta_prior.max_findings must be a positive integer');
        return n; })(),
      partialAssessment: doc.delta_prior.partial_assessment === true,
    } } : {}),
  };
}

export function loadInterRoundPolicy(path = REVIEW_INTER_ROUND_POLICY_FILE): InterRoundPolicy {
  return parseInterRoundPolicy(readFileSync(path, 'utf8'));
}

// ── facts ────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface ReviewRoundIn {
  readonly head: string;
  readonly reviewer: string;
  readonly verdict: string;
  readonly mustFix: readonly string[];
  /** Reviewed diff size (chars) and file count, when the round saved them. */
  readonly diffChars?: number;
  readonly diffFiles?: number;
}
export interface InterRoundInput {
  readonly pr: number;
  /** Rounds oldest first. */
  readonly rounds: readonly ReviewRoundIn[];
  /** Findings the review loop's triage already rejected as over-strict (same-finding match). */
  readonly rejected?: readonly string[];
  /** PR files (count) and main commits that touched them since the first review. */
  readonly prFiles?: number;
  readonly mainTouches?: number;
  /** The PR merged main after its last reviewed head (its head is a main merge) — main movement is already absorbed. */
  readonly mainMergedSinceReview?: boolean;
  /** Paths or requirement ids inside the goal contract; a finding naming only `backticked` names outside it is scope. */
  readonly contractNames?: readonly string[];
}

/** Strip carried-over prefixes («앞 지적(…):», «[NEW-…]») and the evidence tail so a repeated finding compares by its claim. */
export function findingClaim(text: string): string {
  let s = text;
  for (;;) {
    const n = s.replace(/^\s*(?:앞 지적\([^)]*\)\s*:\s*|기존 결함이 열려 있다\s*:\s*|\[[A-Z-]+\]\s*)/u, '');
    if (n === s) break;
    s = n;
  }
  return s.split('— 근거')[0]!.trim();
}
function tokens(s: string, min: number): Set<string> {
  return new Set((s.toLowerCase().match(/[`\p{L}\p{N}_./-]+/gu) ?? []).filter(t => [...t].length >= min));
}
export function sameFinding(a: string, b: string, p: Pick<InterRoundPolicy, 'sameOverlap' | 'tokenMin'>): boolean {
  const A = tokens(findingClaim(a), p.tokenMin);
  const B = tokens(findingClaim(b), p.tokenMin);
  let shared = 0;
  for (const t of A) if (B.has(t)) shared += 1;
  return shared / Math.max(1, Math.min(A.size, B.size)) >= p.sameOverlap;
}

export interface ClassedFinding { readonly text: string; readonly class: FindingClass; readonly security4?: string; readonly proofDemand: boolean; readonly repeated: boolean; readonly contradiction?: string }

export function classifyFinding(text: string, p: InterRoundPolicy, ctx: { rejected?: readonly string[]; contractNames?: readonly string[] } = {}): Omit<ClassedFinding, 'repeated'> {
  const claim = findingClaim(text);
  const proofDemand = p.proofDemand.some(re => re.test(claim));
  for (const k of p.classOrder) {
    if (k === 'security4') {
      const hit = Object.entries(p.security4).find(([, list]) => list.some(re => re.test(claim)));
      if (hit) return { text: claim, class: 'security4', security4: hit[0], proofDemand };
      continue;
    }
    if (k === 'over-strict' && ctx.rejected?.some(r => sameFinding(r, claim, p))) return { text: claim, class: 'over-strict', proofDemand };
    if (k === 'scope' && ctx.contractNames?.length) {
      const named = [...claim.matchAll(/`([^`]+)`/gu)].map(m => m[1]!);
      if (named.length && named.every(n => !ctx.contractNames!.some(c => c.endsWith(n) || n.endsWith(c)))) return { text: claim, class: 'scope', proofDemand };
    }
    if (p.patterns[k].some(re => re.test(claim))) return { text: claim, class: k, proofDemand };
  }
  return { text: claim, class: 'core', proofDemand };
}

export interface RoundFacts {
  readonly round: number;
  readonly findings: number;
  readonly new: number;
  readonly resolved: number;
  readonly repeated: number;
  readonly diffGrowth: number | null;
  readonly diffGrown: boolean;
  readonly reviewerDrift: boolean;
  readonly mainTouchPerFile: number | null;
  readonly classes: Readonly<Record<FindingClass, number>>;
}

function roundDelta(cur: readonly string[], prev: readonly string[], p: InterRoundPolicy) {
  const repeated = cur.filter(c => prev.some(x => sameFinding(c, x, p)));
  return { repeated, new: cur.length - repeated.length, resolved: prev.filter(x => !cur.some(c => sameFinding(c, x, p))).length };
}

export interface RoundTriage {
  readonly pr: number;
  readonly head: string;
  readonly facts: RoundFacts;
  readonly findings: readonly ClassedFinding[];
  readonly verdict: RoundVerdict;
  readonly why: string;
  readonly prescription: Prescription & { readonly due: string };
}

/** Triage the LAST round of `i.rounds` against the previous one. Null before `from_round`. */
export function triageRound(i: InterRoundInput, p: InterRoundPolicy, now: Date): RoundTriage | null {
  const n = i.rounds.length;
  if (!n || n < p.fromRound) return null;
  const cur = i.rounds[n - 1]!;
  const prev = i.rounds[n - 2];
  const delta = roundDelta(cur.mustFix, prev?.mustFix ?? [], p);
  const contradictions: string[] = [];
  const action = (text: string): 'retain' | 'remove' | 'above' | 'below' | null => {
    const claim = findingClaim(text);
    // A negated action or multiple actions is ambiguous, not evidence of opposition.
    if (/\b(?:not|never|do not|don't)\b|않|말아|금지/iu.test(claim)) return null;
    const matches = (['retain', 'remove', 'above', 'below'] as const).filter(k => p.contradiction?.[k].some(re => re.test(claim)));
    return matches.length === 1 ? matches[0]! : null;
  };
  const opposite = { retain: 'remove', remove: 'retain', above: 'below', below: 'above' } as const;
  const context = (text: string, kind: keyof typeof opposite): string => {
    let claim = findingClaim(text).toLowerCase();
    for (const re of p.contradiction?.[kind] ?? []) claim = claim.replace(re, ' ');
    // Grammatical connectors differ between inverse commands; all substantive context must agree.
    return [...tokens(claim, p.tokenMin)].filter(t => t !== 'the' && t !== 'from').join('\u0000');
  };
  const target = (text: string): string | null => {
    const names = [...findingClaim(text).matchAll(/`([^`]+)`/gu)].map(m => m[1]!.toLowerCase());
    return names.length === 1 ? names[0]! : null;
  };
  const findings: ClassedFinding[] = cur.mustFix.map((t, index) => {
    const classified = classifyFinding(t, p, { rejected: i.rejected, contractNames: i.contractNames });
    const claimAction = action(t);
    const claimTarget = target(t);
    if (classified.class !== 'security4' && claimAction && claimTarget) {
      for (let r = 0; r < n - 1; r += 1) {
        const prior = i.rounds[r]!;
        const j = prior.mustFix.findIndex(old => target(old) === claimTarget && action(old) === opposite[claimAction]
          && context(old, opposite[claimAction]) === context(t, claimAction) && sameFinding(old, t, p) && classifyFinding(old, p).class !== 'security4');
        if (j >= 0) {
          const contradiction = `review-inter-round.yaml classes.contradiction: r${r + 1} #${j + 1} ${findingClaim(prior.mustFix[j]!)} ↔ r${n} #${index + 1} ${findingClaim(t)}`;
          contradictions.push(contradiction);
          return { ...classified, class: 'over-strict', contradiction, repeated: delta.repeated.includes(t) };
        }
      }
    }
    return { ...classified, repeated: delta.repeated.includes(t) };
  });
  const classes = Object.fromEntries(FINDING_CLASSES.map(k => [k, findings.filter(f => f.class === k).length])) as Record<FindingClass, number>;
  const growth = cur.diffChars && prev?.diffChars ? cur.diffChars / prev.diffChars : null;
  const facts: RoundFacts = {
    round: n, findings: findings.length, new: delta.new, resolved: delta.resolved, repeated: delta.repeated.length,
    diffGrowth: growth, diffGrown: growth !== null && growth >= p.diffGrowthRatio,
    reviewerDrift: prev !== undefined && cur.reviewer !== prev.reviewer,
    mainTouchPerFile: i.prFiles && i.mainTouches !== undefined ? i.mainTouches / i.prFiles : null,
    classes,
  };
  // A reviewer often restates one finding several times in a round — growth counts distinct findings, not lines.
  const distinct = (list: readonly string[]) => list.reduce<string[]>((acc, t) => acc.some(x => sameFinding(x, t, p)) ? acc : [...acc, t], []).length;
  // Trailing rounds in which a core (not proof-demand, not rejected) finding of the round before came back.
  let coreRepeatRounds = 0;
  for (let k = n - 1; k >= 1; k -= 1) {
    const back = roundDelta(i.rounds[k]!.mustFix, i.rounds[k - 1]!.mustFix, p).repeated
      .map(t => classifyFinding(t, p, { rejected: i.rejected, contractNames: i.contractNames }))
      .filter(f => f.class === 'core' && !f.proofDemand);
    if (!back.length) break;
    coreRepeatRounds += 1;
  }
  const newStreak = (len: number) => n > len && Array.from({ length: len }, (_, j) => n - 1 - j)
    .every(k => roundDelta(i.rounds[k]!.mustFix, i.rounds[k - 1]!.mustFix, p).new > 0);
  const grewEachRound = n > p.rerollGrowthRounds && Array.from({ length: p.rerollGrowthRounds }, (_, j) => n - 1 - j)
    .every(k => distinct(i.rounds[k]!.mustFix) > distinct(i.rounds[k - 1]!.mustFix)) && newStreak(p.rerollGrowthRounds);
  const oversized = (i.prFiles ?? cur.diffFiles ?? 0) >= p.splitFiles;
  const binding = findings.filter(f => f.class !== 'over-strict' && f.class !== 'stale');
  const rules: Record<RoundVerdict, () => string | null> = {
    'security-only': () => classes.security4 ? `security4 ${findings.filter(f => f.security4).map(f => f.security4).join('·')}` : null,
    'brain-swap': () => coreRepeatRounds + 1 >= p.brainSwapSameCoreRounds && coreRepeatRounds > 0 ? `same core finding in ${coreRepeatRounds + 1} rounds` : null,
    reroll: () => {
      if (!i.mainMergedSinceReview && facts.mainTouchPerFile !== null && facts.mainTouchPerFile >= p.rerollMainTouchPerFile)
        return `main moved ${facts.mainTouchPerFile.toFixed(1)} commits per PR file`;
      return grewEachRound && !oversized ? `findings grew in each of the last ${p.rerollGrowthRounds} rounds` : null;
    },
    split: () => {
      const side = classes.scope + classes.edge;
      if (side && side / Math.max(1, binding.length) >= p.splitShare) return `scope ${classes.scope} ⊕ edge ${classes.edge} of ${binding.length}`;
      return oversized && newStreak(p.splitNewRounds) ? `oversized diff still draws new findings` : null;
    },
    prove: () => {
      const core = findings.filter(f => f.class === 'core');
      return core.length && core.every(f => f.proofDemand) ? `${core.length} contested core finding(s) ask for proof` : null;
    },
    delegate: () => findings.length && !binding.length ? 'only over-strict ⊕ stale findings' : null,
    continue: () => 'converging',
  };
  let verdict: RoundVerdict = 'continue';
  let why = 'converging';
  for (const v of p.verdictOrder) {
    const hit = rules[v]();
    if (hit) { verdict = v; why = hit; break; }
  }
  // An entirely non-binding contradictory round goes straight to the existing delegation tick.
  if (contradictions.length && !binding.length) {
    verdict = 'delegate';
    why = contradictions.join('; ');
  } else if (contradictions.length) {
    why += `; ${contradictions.join('; ')}`;
  }
  const rx = p.prescriptions[verdict];
  return { pr: i.pr, head: cur.head, facts, findings, verdict, why,
    prescription: { ...rx, door: rx.door.replaceAll('<pr>', String(i.pr)), due: new Date(now.getTime() + rx.dueMin * 60_000).toISOString() } };
}

/** Same-tick prescription for PRs exceeding 3 review rounds: every >3 round PR resolves to prove, split, or delegate. */
export function triageOver3RoundPr(i: InterRoundInput, p: InterRoundPolicy, now: Date): RoundTriage | null {
  const t = triageRound(i, p, now);
  if (!t || t.facts.round <= 3) return t;
  if (t.verdict === 'prove' || t.verdict === 'split' || t.verdict === 'delegate') return t;
  const verdict: 'prove' | 'split' | 'delegate' = (t.facts.classes.edge + t.facts.classes.scope) > 0
    ? 'split'
    : t.findings.some(f => f.proofDemand)
      ? 'prove'
      : (t.facts.classes['over-strict'] + t.facts.classes.stale) > 0
        ? 'delegate'
        : 'prove';
  const rx = p.prescriptions[verdict];
  return {
    ...t,
    verdict,
    why: `${t.why}; round ${t.facts.round} > 3`,
    prescription: { ...rx, door: rx.door.replaceAll('<pr>', String(i.pr)), due: new Date(now.getTime() + rx.dueMin * 60_000).toISOString() },
  };
}

// ── reader: the saved rounds of a PR (the same review-results files the review door counts) ──────────────────────

/** The PR's model rounds oldest first (one per head · the latest result of a head wins) ⊕ the review loop's triage rejections ⊕
 *  `unreadable` = this PR's review rows that could not be parsed (REVIEW-TRIAGE-DEFAULT-NOT-EDGE: a caller that needs the full history
 *  fails closed on it). */
export interface SavedR1 {
  /** The r1 evaluation's core claims (`r1Eval.core[].text` of the earliest row carrying it · REVIEW-TRIAGE-AT-HAND-DOOR #46362). */
  readonly core: readonly string[];
  /** Its edges with their r1 class (`r1Eval.edges[]` · disposition scene / reject / cell / post-land). */
  readonly edges: readonly { readonly text: string; readonly cls: string }[];
  /** The r1 cores still open after the latest gated round (`r1Gate.open`) · null = no gated round yet. */
  readonly open: readonly string[] | null;
}
export function readSavedRounds(pr: number, root: string): Pick<InterRoundInput, 'rounds' | 'rejected'> & { unreadable: number; unreadableFiles: string[]; files: string[]; r1: SavedR1 | null } {
  const dir = join(root, 'review-results');
  let names: string[];
  // #46224 terra r4: no directory = nothing saved yet · a directory that cannot be listed is unreadable history (callers fail closed).
  try { names = readdirSync(dir); } catch (e) { const missing = (e as NodeJS.ErrnoException).code === 'ENOENT'; return { rounds: [], rejected: [], unreadable: missing ? 0 : 1, unreadableFiles: missing ? [] : ['*'], files: [], r1: null }; }
  let unreadable = 0;
  const unreadableFiles: string[] = [];
  // OP 12-14 20:5x: the r1 evaluation the hand door saved (earliest row carrying a valid one) and the latest gate's open cores.
  let r1At = ''; let r1: Omit<SavedR1, 'open'> | null = null; let gateAt = ''; let open: string[] | null = null;
  const texts = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  const byHead = new Map<string, ReviewRoundIn & { at: string }>();
  const rejected: string[] = [];
  for (const name of names) {
    if (!name.endsWith('.json') || (!name.startsWith(`pr-${pr}-`) && !name.startsWith(`triage-${pr}-`))) continue;
    let row: Record<string, unknown>;
    try { row = JSON.parse(readFileSync(join(dir, name), 'utf8')) as Record<string, unknown>; } catch { if (name.startsWith(`pr-${pr}-`)) { unreadable += 1; unreadableFiles.push(name); } continue; }
    if (name.startsWith(`triage-${pr}-`)) {
      for (const r of Array.isArray(row.rejected) ? row.rejected : []) if (r && typeof (r as { text?: unknown }).text === 'string') rejected.push((r as { text: string }).text);
      continue;
    }
    if (String(row.pr) !== String(pr) || row.reviewed !== true || typeof row.headCommit !== 'string') continue;
    // LAND-GATE-WAIVER-NOT-REVIEW-WAIVER C1: an OP waiver file (the landing door's gate stamp) is never a model round.
    if (isLandGateWaiver(name, row)) continue;
    const at = typeof row.at === 'string' ? row.at : '';
    const ev = row.r1Eval as { v?: unknown; core?: unknown; edges?: unknown } | undefined;
    if (ev && ev.v === 1 && Array.isArray(ev.core) && Array.isArray(ev.edges) && (!r1 || at < r1At)
      && (ev.core as unknown[]).every(c => !!c && typeof (c as { text?: unknown }).text === 'string')) {
      r1At = at;
      r1 = { core: (ev.core as { text: string }[]).map(c => c.text),
        edges: (ev.edges as unknown[]).flatMap(e => (e && typeof (e as { text?: unknown }).text === 'string'
          ? [{ text: (e as { text: string }).text, cls: String((e as { cls?: unknown }).cls ?? '') }] : [])) };
    }
    const gate = row.r1Gate as { open?: unknown } | undefined;
    if (gate && Array.isArray(gate.open) && at >= gateAt) { gateAt = at; open = texts(gate.open); }
    const prev = byHead.get(row.headCommit);
    if (prev && prev.at >= at) continue;
    byHead.set(row.headCommit, {
      at, head: row.headCommit,
      reviewer: String(row.respondedModel ?? row.model ?? ''),
      verdict: String(row.verdict ?? ''),
      mustFix: Array.isArray(row.mustFix) ? row.mustFix.filter((f): f is string => typeof f === 'string') : [],
      ...(typeof row.reviewInputChars === 'number' ? { diffChars: row.reviewInputChars } : {}),
      ...(typeof row.prDiffFiles === 'number' ? { diffFiles: row.prDiffFiles } : {}),
    });
  }
  const rounds = [...byHead.values()].sort((a, b) => a.at.localeCompare(b.at)).map(({ at: _at, ...r }) => r);
  return { rounds, rejected, unreadable, unreadableFiles, files: names.filter(n => n.startsWith(`pr-${pr}-`) && n.endsWith('.json')), r1: r1 ? { ...r1, open } : null };
}
