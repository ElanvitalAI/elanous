// kit/review-loop/r1-eval — REVIEW-TRIAGE-AT-HAND-DOOR (0.4.16 P0 · owner REVIEW-LOOP · 대표 12-14 19:0x «1라운드에서 평가하고 한 번만» ·
// «엣지는 합성 이벤트·시뮬 월드로» · 19:1x «과한 엣지는 리젝» · 18:5x «보안은 사후») — the one reader of graphs/policies/review-r1-eval.yaml.
//
// S: the finding triage ran only in the waiver judge; the hand's review door showed no class, every round re-reviewed the whole goal
//    and added new musts (12-14: five PRs at r6–r8).
// A: evaluateRound1() — on a PR's first FAIL, every finding → its class by the SAME reader as the waiver judge
//    (review-finding-triage.ts · triageFindings) → a disposition (fix · scene · reject · cell · post-land) by this policy · the result
//    is saved on that review row and never recomputed. gateLaterRound() — from the next round: blocking = a finding that is an r1 core
//    (the same claim) · anything else is a late edge (its class's disposition · a blocking class → scene). openR1Core() — the cores still
//    open after the latest saved round (the round cap reads it). r1StatusFromLedger() — FAIL rounds p90 · edge reject ratio.
// 세 얼굴: 관측 = review row `r1Eval` / `r1Gate` ⊕ ledger rows ⊕ status file / 판단 근거 = review-r1-eval.yaml ⊕ review-finding-triage.yaml /
//          수복과 인계 = core → the author fixes it here · scene → the edge's proof scene (review-core-edge.yaml) · reject → PR comment ·
//          cell → new-cell suggestion · post-land → security-review.yaml window · requirement → a decision (not a repair round).
import { appendFileSync, closeSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { contractTokens, triageFindings, type ReviewTriagePolicy, type TriageContract, type TriageFinding } from '../../land-graph/review-finding-triage.js';
import { sameDeltaClaim } from './delta-prior.js';
import { findingClaim } from './inter-round.js';
import { isLandGateWaiver } from './land-gate-waiver.js';

export const REVIEW_R1_EVAL_POLICY_FILE = resolve(import.meta.dir, '../../../graphs/policies/review-r1-eval.yaml');

export const DISPOSITIONS = ['fix', 'scene', 'reject', 'cell', 'post-land'] as const;
export type Disposition = typeof DISPOSITIONS[number];
type EdgeDisposition = Exclude<Disposition, 'fix'>;

export interface R1EvalPolicy {
  readonly enabled: boolean;
  readonly roundCap: number;
  readonly splitFirstCores: number;
  readonly splitFirstOverlap: number;
  readonly dispositions: Readonly<Record<string, Disposition>>;
  readonly defaultDisposition: EdgeDisposition;
  /** A finding no triage rule matched (rule `default`): `fix` = an r1 core (fail-safe) · otherwise its class's disposition. */
  readonly unmatchedDisposition: Disposition;
  readonly shouldFixBlocking: EdgeDisposition;
  readonly lateBlocking: EdgeDisposition;
  /** Word-overlap share for «the same claim as an r1 core» (0 < x ≤ 1). */
  readonly regressionOverlap: number;
  readonly rejectReason: Readonly<Record<string, string>>;
  readonly requirementMarkers: readonly RegExp[];
  readonly requirementDoor: string;
  readonly ledger: string;
  readonly status: string;
  readonly metric: { readonly windowDays: number; readonly failRoundsP90Max: number; readonly edgeRejectInfoMinEvaluations: number;
    readonly preLandSecurityWaitsMax: number; readonly edgeBlockedLandsMax: number; readonly landLedger: string; readonly landLedgerTailBytes: number };
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const fail = (m: string): never => { throw new Error(`review-r1-eval policy: ${m}`); };
const nat = (o: Record<string, unknown>, k: string, w = ''): number => (typeof o[k] === 'number' && Number.isInteger(o[k]) && (o[k] as number) >= 1 ? o[k] as number : fail(`${w}${k} must be an integer ≥ 1`));
const disp = (v: unknown, w: string): Disposition => (typeof v === 'string' && (DISPOSITIONS as readonly string[]).includes(v) ? v as Disposition : fail(`${w} must be one of ${DISPOSITIONS.join(' · ')}`));
const edgeDisp = (v: unknown, w: string): EdgeDisposition => { const d = disp(v, w); return d === 'fix' ? fail(`${w} must not be fix (only an r1 core is fixed)`) : d; };
const whole = (o: Record<string, unknown>, k: string, w = ''): number => (typeof o[k] === 'number' && Number.isInteger(o[k]) && (o[k] as number) >= 0 ? o[k] as number : fail(`${w}${k} must be an integer ≥ 0`));
const str = (o: Record<string, unknown>, k: string, w = ''): string => (typeof o[k] === 'string' && (o[k] as string).trim() ? (o[k] as string).trim() : fail(`${w}${k} must be a non-empty string`));

export function parseR1EvalPolicy(text: string): R1EvalPolicy {
  const p = parse(text) as unknown;
  if (!isObj(p)) return fail('not a mapping');
  if (p.version !== 1) fail('version must be 1');
  if (typeof p.enabled !== 'boolean') fail('enabled must be true/false');
  const d = isObj(p.dispositions) ? p.dispositions : fail('dispositions must be a mapping');
  const dispositions = Object.fromEntries(Object.entries(d).map(([k, v]) => [k, disp(v, `dispositions.${k}`)]));
  // 대표 12-07 21:5x · 12-13 08:0x: security-4 is post-land — a policy that makes a security class an r1 core is refused at load.
  if (Object.entries(dispositions).some(([k, v]) => k.startsWith('security') && v === 'fix')) fail('a security class must not be fix (security-4 is post-land)');
  const rr = isObj(p.reject_reason) ? p.reject_reason : fail('reject_reason must be a mapping');
  const req = isObj(p.requirement_review) ? p.requirement_review : fail('requirement_review section missing');
  const markers = Array.isArray(req.markers) ? (req.markers as unknown[]).map((s, i) => {
    if (typeof s !== 'string') return fail(`requirement_review.markers[${i}] must be a regex string`);
    try { return new RegExp(s, 'iu'); } catch (e) { return fail(`requirement_review.markers[${i}] is no regex: ${String(e)}`); }
  }) : fail('requirement_review.markers must be a list');
  const m = isObj(p.metric) ? p.metric : fail('metric section missing');
  return {
    enabled: p.enabled as boolean,
    roundCap: nat(p, 'round_cap'),
    splitFirstCores: nat(p, 'split_first_cores'),
    splitFirstOverlap: typeof p.split_first_overlap === 'number' && p.split_first_overlap > 0 && p.split_first_overlap <= 1
      ? p.split_first_overlap : fail('split_first_overlap must be a number in (0, 1]'),
    dispositions,
    defaultDisposition: edgeDisp(p.default_disposition, 'default_disposition'),
    unmatchedDisposition: disp(p.unmatched_disposition, 'unmatched_disposition'),
    shouldFixBlocking: edgeDisp(p.should_fix_blocking, 'should_fix_blocking'),
    lateBlocking: edgeDisp(p.late_blocking, 'late_blocking'),
    regressionOverlap: typeof p.regression_overlap === 'number' && p.regression_overlap > 0 && p.regression_overlap <= 1
      ? p.regression_overlap : fail('regression_overlap must be a number in (0, 1]'),
    rejectReason: Object.fromEntries(Object.entries(rr).map(([k, v]) => [k, typeof v === 'string' && v.trim() ? v.trim() : fail(`reject_reason.${k} must be a string`)])),
    requirementMarkers: markers,
    requirementDoor: str(req, 'door', 'requirement_review.'),
    ledger: str(p, 'ledger'),
    status: str(p, 'status'),
    metric: { windowDays: nat(m, 'window_days', 'metric.'), failRoundsP90Max: nat(m, 'fail_rounds_p90_max', 'metric.'),
      edgeRejectInfoMinEvaluations: nat(m, 'edge_reject_info_min_evaluations', 'metric.'),
      preLandSecurityWaitsMax: whole(m, 'pre_land_security_waits_max', 'metric.'), edgeBlockedLandsMax: whole(m, 'edge_blocked_lands_max', 'metric.'),
      landLedger: str(m, 'land_ledger', 'metric.'),
      landLedgerTailBytes: nat(m, 'land_ledger_tail_bytes', 'metric.') },
  };
}

export function loadR1EvalPolicy(path = process.env.ELANOUS_REVIEW_R1_EVAL_POLICY || REVIEW_R1_EVAL_POLICY_FILE): R1EvalPolicy {
  return parseR1EvalPolicy(readFileSync(path, 'utf8'));
}
/** null = unreadable / invalid (the door then keeps its old behavior — never a silent pass). */
export function tryLoadR1EvalPolicy(path?: string): R1EvalPolicy | null {
  try { return loadR1EvalPolicy(path); } catch { return null; }
}

// ── the r1 evaluation ────────────────────────────────────────────────────────────────────────────────────────────

export interface R1Core { readonly text: string; readonly cls: string; readonly rule: string; readonly requirementReview?: true }
export interface R1Edge {
  readonly text: string; readonly cls: string; readonly rule: string; readonly disposition: EdgeDisposition;
  readonly source: 'must' | 'should' | 'late';
  /** scene disposition: the proof scene the edge closes with (review-core-edge.yaml recipe) · status planned until a run proves it. */
  readonly scene?: { readonly id: string; readonly status: 'planned' };
  /** reject disposition: the one reason line (the PR comment carries it). */
  readonly reason?: string;
}
export interface SplitCoreGroup {
  readonly theme: string;
  readonly items: readonly { readonly index: number; readonly text: string }[];
}
export interface R1Eval {
  readonly v: 1;
  readonly pr: number;
  readonly head: string;
  readonly at: string;
  readonly core: readonly R1Core[];
  readonly edges: readonly R1Edge[];
  /** The core work is above the policy split size (review-finding-triage.yaml split) — a suggestion, never a must. */
  readonly splitSuggested: boolean;
  /** REVIEW-SPLIT-FIRST-WHEN-MANY: when r1 cores exceed `split_first_cores`, the cores grouped by shared meaning (advisory). */
  readonly splitGroups?: readonly SplitCoreGroup[];
  readonly counts: Readonly<Record<string, number>>;
  readonly summary: string;
}

export interface R1EvalInput {
  readonly pr: number;
  readonly head: string;
  readonly at: string;
  readonly mustFix: readonly string[];
  readonly shouldFix?: readonly string[];
  readonly size?: { readonly files: number; readonly lines: number } | null;
  readonly contract?: TriageContract | null;
  /** The proof scene id of an edge (kit/review-loop/proof.ts edgeRecipes · review-core-edge.yaml). */
  readonly sceneOf: (text: string) => string;
}

const blockingOf = (f: TriageFinding, t: ReviewTriagePolicy) => t.blocking.includes(f.cls);
/** An r1 core: a blocking class, or (fail-safe) a finding no triage rule matched when the policy says `unmatched_disposition: fix`. */
const r1CoreOf = (f: TriageFinding, t: ReviewTriagePolicy, p: R1EvalPolicy) => blockingOf(f, t) || (f.rule === 'default' && p.unmatchedDisposition === 'fix');

function edgeOf(f: TriageFinding, d: EdgeDisposition, source: R1Edge['source'], p: R1EvalPolicy, sceneOf: (t: string) => string): R1Edge {
  return { text: f.text, cls: f.cls, rule: f.rule, disposition: d, source,
    ...(d === 'scene' ? { scene: { id: sceneOf(f.text), status: 'planned' as const } } : {}),
    ...(d === 'reject' ? { reason: p.rejectReason[f.cls] ?? p.rejectReason.default ?? 'over-strict' } : {}) };
}

/** The disposition of a non-core finding: its class's (policy) — a blocking class here takes `blockingAs`. */
function dispositionOf(f: TriageFinding, t: ReviewTriagePolicy, p: R1EvalPolicy, blockingAs: EdgeDisposition): EdgeDisposition {
  if (r1CoreOf(f, t, p)) return blockingAs;
  const d = p.dispositions[f.cls] ?? p.defaultDisposition;
  return d === 'fix' ? blockingAs : d;
}

/** The first FAIL of a PR → its fixed evaluation (pure). Must findings of a blocking class are the r1 cores; every other finding is an
 *  edge with its disposition. */
export function evaluateRound1(i: R1EvalInput, t: ReviewTriagePolicy, p: R1EvalPolicy): R1Eval {
  const must = triageFindings({ findings: i.mustFix, size: i.size ?? null, contract: i.contract ?? null }, t);
  const should = triageFindings({ findings: i.shouldFix ?? [], contract: i.contract ?? null }, t);
  const core: R1Core[] = [];
  const edges: R1Edge[] = [];
  for (const f of must.findings) {
    if (r1CoreOf(f, t, p)) {
      const requirement = p.requirementMarkers.some(r => r.test(findingClaim(f.text)));
      core.push({ text: f.text, cls: f.cls, rule: f.rule, ...(requirement ? { requirementReview: true as const } : {}) });
    } else edges.push(edgeOf(f, dispositionOf(f, t, p, p.defaultDisposition), 'must', p, i.sceneOf));
  }
  for (const f of should.findings) edges.push(edgeOf(f, dispositionOf(f, t, p, p.shouldFixBlocking), 'should', p, i.sceneOf));
  const counts: Record<string, number> = { core: core.length };
  for (const e of edges) counts[e.disposition] = (counts[e.disposition] ?? 0) + 1;
  const requirement = core.filter(c => c.requirementReview).length;
  if (requirement) counts.requirement = requirement;
  const summary = Object.entries(counts).filter(([, n]) => n > 0).map(([k, n]) => `${k} ${n}`).join(' · ') || 'no findings';
  return {
    v: 1, pr: i.pr, head: i.head, at: i.at, core, edges, splitSuggested: must.verdict === 'split',
    ...(core.length > p.splitFirstCores ? { splitGroups: groupCoreFindings(core, p, t.contract.tokenMin) } : {}),
    counts, summary,
  };
}

const GENERIC_RULES = new Set(['default', 'reviewer-core-label', 'r1-core', 'carry-r1-core', 'carry-inherited-core', 'carry-over']);

/** Group r1 core findings by shared meaning (same specific triage rule or claim word overlap ≥ `splitFirstOverlap`). */
export function groupCoreFindings(cores: readonly R1Core[], p: Pick<R1EvalPolicy, 'splitFirstOverlap'>, tokenMin = 2): SplitCoreGroup[] {
  const n = cores.length;
  if (!n) return [];
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x: number): number => (parent[x] === x ? x : (parent[x] = find(parent[x]!)));
  const unite = (a: number, b: number) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[rb] = ra; };
  const ruleKey = cores.map(c => (GENERIC_RULES.has(c.rule) ? '' : c.rule.split('.')[0] ?? ''));
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if ((ruleKey[i] && ruleKey[i] === ruleKey[j]) || claimOverlap(cores[i]!.text, cores[j]!.text, tokenMin) >= p.splitFirstOverlap) unite(i, j);
    }
  }
  const buckets = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    const list = buckets.get(r) ?? [];
    list.push(i);
    buckets.set(r, list);
  }
  return [...buckets.values()].map((idxs) => {
    const freq = new Map<string, number>();
    const firstTokens: string[] = [];
    for (const idx of idxs) {
      const toks = contractTokens(findingClaim(cores[idx]!.text), tokenMin);
      for (const tok of toks) {
        freq.set(tok, (freq.get(tok) ?? 0) + 1);
        if (idx === idxs[0]) firstTokens.push(tok);
      }
    }
    const shared = [...freq.entries()].filter(([, c]) => c >= 2).sort((a, b) => b[1] - a[1]).map(([t]) => t).slice(0, 3);
    const theme = (shared.length ? shared : firstTokens.slice(0, 3)).join(' · ') || '기타';
    return { theme, items: idxs.map(idx => ({ index: idx + 1, text: cores[idx]!.text })) };
  });
}

/** A saved `r1Eval` field → the evaluation, or null when malformed (the reader then recomputes from that row's findings). */
export function readR1Eval(v: unknown): R1Eval | null {
  if (!isObj(v) || v.v !== 1 || typeof v.pr !== 'number' || typeof v.head !== 'string' || !Array.isArray(v.core) || !Array.isArray(v.edges)) return null;
  if (!(v.core as unknown[]).every(c => isObj(c) && typeof c.text === 'string')) return null;
  if (!(v.edges as unknown[]).every(e => isObj(e) && typeof e.text === 'string' && typeof e.disposition === 'string')) return null;
  return v as unknown as R1Eval;
}

// ── later rounds ─────────────────────────────────────────────────────────────────────────────────────────────────

export type SameClaim = (a: string, b: string) => boolean;
/** Shared words of two claims over the larger word set (the triage reader's tokenizer · contractTokens) — 0..1. */
export function claimOverlap(a: string, b: string, tokenMin: number): number {
  const A = contractTokens(findingClaim(a), tokenMin); const B = contractTokens(findingClaim(b), tokenMin);
  let shared = 0;
  for (const w of A) if (B.has(w)) shared += 1;
  return shared / Math.max(1, A.size, B.size);
}
/** Same claim = the exact claim key (delta-prior) or, with a policy, word overlap ≥ `regression_overlap` (a reworded re-raise of an r1
 *  core still counts · a new finding sharing two words does not). */
export const sameClaimWith = (p?: Pick<R1EvalPolicy, 'regressionOverlap'>, t?: Pick<ReviewTriagePolicy, 'contract'>): SameClaim => (a, b) =>
  sameDeltaClaim(a, b) || (!!p && !!t && claimOverlap(a, b, t.contract.tokenMin) >= p.regressionOverlap);

export interface R1Gate {
  readonly r1Head: string;
  /** Findings of this round that are an r1 core (open, or a closed one back) — the only blocking ones. */
  readonly blocking: readonly string[];
  /** r1 cores still open after this round · closed = the rest. */
  readonly open: readonly string[];
  readonly closed: readonly string[];
  /** Findings of this round that are no r1 core — never blocking (their class's disposition · a blocking class → scene). */
  readonly late: readonly R1Edge[];
}

/** A later round's findings against the fixed r1 evaluation (pure · no reclassification of r1). */
export function gateLaterRound(r1: R1Eval, mustFix: readonly string[], same: SameClaim, t: ReviewTriagePolicy, p: R1EvalPolicy,
  sceneOf: (text: string) => string): R1Gate {
  const isCore = (text: string) => r1.core.some(c => same(c.text, text));
  const blocking = mustFix.filter(isCore);
  const open = r1.core.filter(c => blocking.some(b => same(c.text, b))).map(c => c.text);
  const closed = r1.core.filter(c => !open.includes(c.text)).map(c => c.text);
  const others = mustFix.filter(m => !isCore(m));
  const late = triageFindings({ findings: others }, t).findings.map(f => edgeOf(f, dispositionOf(f, t, p, p.lateBlocking), 'late', p, sceneOf));
  return { r1Head: r1.head, blocking, open, closed, late };
}

// ── saved rows → r1 · open cores ─────────────────────────────────────────────────────────────────────────────────

export function isLateFindingConfirmation(row: Record<string, unknown>): boolean {
  return row.verdict === 'warn' && row.modelVerdict === 'fail' && isObj(row.r1Gate)
    && Array.isArray(row.r1Gate.late) && row.r1Gate.late.some(f => isObj(f) && typeof f.text === 'string' && f.text.trim());
}

export interface SavedRow { readonly file: string; readonly head: string; readonly at: string; readonly row: Record<string, unknown> }

/** The PR's saved review rows (review-results · one per head, the latest result of a head wins) oldest first. */
export function readPrReviewRows(pr: number | string, root: string, files?: string[]): SavedRow[] {
  const dir = join(root, 'review-results');
  let names: string[];
  try { names = files ?? readdirSync(dir); } catch { return []; }
  const byHead = new Map<string, SavedRow>();
  for (const name of names) {
    // REVIEW-SAME-HEAD-SCOPED-NO-OVERWRITE: a scoped review (scoped-<kind>-<PR>-<head12>.json) is never the head's round row (nor its r1).
    if (!name.endsWith('.json') || !name.includes(`-${pr}-`) || name.startsWith('triage-') || name.startsWith('cap-override-') || name.startsWith('scoped-')) continue;
    let row: Record<string, unknown>;
    try { row = JSON.parse(readFileSync(join(dir, name), 'utf8')) as Record<string, unknown>; } catch { continue; }
    if (!row || String(row.pr) !== String(pr) || row.reviewed !== true || typeof row.headCommit !== 'string' || typeof row.verdict !== 'string') continue;
    // LAND-GATE-WAIVER-NOT-REVIEW-WAIVER C1: an OP waiver file (the landing door's gate stamp) is never a round row of its head.
    if (isLandGateWaiver(name, row)) continue;
    const head = row.headCommit.toLowerCase();
    const at = typeof row.at === 'string' ? row.at : '';
    const prev = byHead.get(head);
    if (prev && prev.at >= at) continue;
    byHead.set(head, { file: name, head, at, row });
  }
  return [...byHead.values()].sort((a, b) => a.at.localeCompare(b.at));
}

const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

export interface R1Found { readonly r1: R1Eval; readonly row: SavedRow; readonly source: 'saved' }

/** The PR's r1 evaluation = the one the door SAVED (every later row carries a copy · the row of its head is found by the evaluation's
 *  own head). A FAIL saved before this door is never re-evaluated under today's policy (#46362 terra r1 #5): such a PR keeps the old
 *  cap release, and its first FAIL through the door is its r1 — evaluated once and saved then. null = no saved evaluation. */
export function findR1(rows: readonly SavedRow[]): R1Found | null {
  for (const row of rows) {
    const r1 = readR1Eval(row.row.r1Eval);
    if (!r1) continue;
    const own = rows.find(r => r.head === r1.head.toLowerCase()) ?? row;
    return { r1, row: own, source: 'saved' };
  }
  return null;
}

/** Claims a saved row marks closed: findings[].fixed ⊕ deltaFindings FIXED ⊕ loopBreaker.fixedFindings. */
function fixedClaims(row: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const f of Array.isArray(row.findings) ? row.findings : []) if (isObj(f) && f.fixed === true && typeof f.text === 'string') out.push(f.text);
  for (const d of Array.isArray(row.deltaFindings) ? row.deltaFindings : []) if (isObj(d) && d.status === 'fixed' && typeof d.finding === 'string') out.push(d.finding);
  if (isObj(row.loopBreaker)) out.push(...strs(row.loopBreaker.fixedFindings));
  return out;
}

/** r1 cores still open after the latest saved round: that round's `r1Gate.open` · the r1 row itself = every core · an older row
 *  without a gate = the cores its musts still name and it does not mark fixed (#46280: a FIXED claim carried in mustFix is closed). */
export function openR1Core(rows: readonly SavedRow[], found: R1Found, same: SameClaim): string[] {
  const latest = rows[rows.length - 1];
  if (!latest || latest.head === found.row.head) return found.r1.core.map(c => c.text);
  const gate = latest.row.r1Gate;
  if (isObj(gate) && Array.isArray(gate.open)) return strs(gate.open);
  const musts = strs(latest.row.mustFix);
  const fixed = fixedClaims(latest.row);
  return found.r1.core.filter(c => musts.some(m => same(c.text, m)) && !fixed.some(x => same(c.text, x))).map(c => c.text);
}

// ── ledger · status ──────────────────────────────────────────────────────────────────────────────────────────────

export type LedgerRow =
  | { at: string; kind: 'r1-eval'; pr: number; head: string; counts: Record<string, number>; splitSuggested: boolean; source: 'saved' | 'recomputed' }
  | { at: string; kind: 'round'; pr: number; head: string; modelVerdict: string; verdict: string; gated: boolean; open?: number; late?: number }
  | { at: string; kind: 'cap'; pr: number; head: string; decision: 'r1-core-open' | 'r1-core-closed'; open: number; previousRounds: number };

export function appendR1Ledger(root: string, p: R1EvalPolicy, row: LedgerRow): void {
  const path = join(root, p.ledger);
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `${JSON.stringify(row)}\n`);
}

export function readR1Ledger(root: string, p: R1EvalPolicy): LedgerRow[] {
  let text: string;
  try { text = readFileSync(join(root, p.ledger), 'utf8'); } catch { return []; }
  const out: LedgerRow[] = [];
  for (const line of text.split('\n')) { if (!line.trim()) continue; try { out.push(JSON.parse(line) as LedgerRow); } catch { /* a torn line */ } }
  return out;
}

const p90 = (xs: readonly number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(0.9 * s.length) - 1)]!;
};

export interface SecurityWaitRow { readonly pr: number; readonly policy_key: string | null }
export interface LandStats { readonly preLandSecurityWaits: number; readonly securityWaitRows: readonly SecurityWaitRow[]; readonly edgeBlockedLands: number }

/** Land ledger decisions in the window: a security-4 wait / refusal before landing (post-land rule = 0 expected) · a review-must-fix
 *  refusal of a PR whose latest gated round had no open r1 core (an edge blocked a landing). Distinct PR heads. */
export function landStats(landRows: readonly Record<string, unknown>[], gatedOpen: ReadonlyMap<string, number>): LandStats {
  const sec = new Map<number, SecurityWaitRow>(); const edge = new Set<string>();
  for (const r of landRows) {
    if (r.event !== 'decision' || (r.action !== 'wait' && r.action !== 'refuse')) continue;
    const key = `${String(r.pr)}@${String(r.head ?? '').slice(0, 12)}`;
    const why = String(r.why ?? '');
    if ((r.cls === 'security-finding' || (r.cls === 'review-required' && /security-4/.test(why))) && typeof r.pr === 'number') {
      const policyKey = r.cls === 'review-required' && why.startsWith('security-4 ')
        ? 'land-review-hold.yaml#require_review.security4_path_contact' : null;
      sec.set(r.pr, { pr: r.pr, policy_key: policyKey });
    }
    if (r.cls === 'review-must-fix' && gatedOpen.get(key) === 0) edge.add(key);
  }
  return { preLandSecurityWaits: sec.size, securityWaitRows: [...sec.values()], edgeBlockedLands: edge.size };
}

/** The last `bytes` of a file as lines · `truncated` = the read started inside the file (older rows were not read). */
function tailLines(path: string, bytes: number): { lines: string[]; truncated: boolean } {
  let fd: number | null = null;
  try {
    const size = statSync(path).size;
    const start = Math.max(0, size - bytes);
    const buf = Buffer.alloc(size - start);
    fd = openSync(path, 'r');
    readSync(fd, buf, 0, buf.length, start);
    const lines = buf.toString('utf8').split('\n');
    return { lines: start > 0 ? lines.slice(1) : lines, truncated: start > 0 };
  } catch { return { lines: [], truncated: false }; } finally { if (fd !== null) closeSync(fd); }
}

export interface R1Status {
  readonly at: string;
  readonly window_days: number;
  readonly cleared_prs: number;
  readonly fail_rounds_p90: number | null;
  readonly fail_rounds_max: number | null;
  readonly over_target: readonly number[];
  readonly r1_evaluations: number;
  readonly edges: Readonly<Record<string, number>>;
  readonly edge_reject_ratio: number | null;
  readonly edges_all_accepted_info: boolean;
  readonly pre_land_security_waits: number | null;
  readonly pre_land_security_wait_rows: readonly SecurityWaitRow[] | null;
  readonly edge_blocked_lands: number | null;
}

/** The status the directive sweep reads (pure over the ledger rows ⊕ the land ledger rows · null = unmeasured). */
export function r1Status(rows: readonly LedgerRow[], p: R1EvalPolicy, now: Date, landRows: readonly Record<string, unknown>[] | null): R1Status {
  const since = now.getTime() - p.metric.windowDays * 86_400_000;
  const win = rows.filter(r => Date.parse(r.at) >= since);
  const byPr = new Map<number, { fails: number; last: string; lastAt: string }>();
  const gatedOpen = new Map<string, number>();
  for (const r of win) {
    if (r.kind !== 'round') continue;
    const cur = byPr.get(r.pr) ?? { fails: 0, last: '', lastAt: '' };
    if (r.verdict === 'fail') cur.fails += 1;
    if (r.at >= cur.lastAt) { cur.last = r.verdict; cur.lastAt = r.at; }
    byPr.set(r.pr, cur);
    if (r.gated && typeof r.open === 'number') gatedOpen.set(`${r.pr}@${r.head.slice(0, 12)}`, r.open);
  }
  // «warn» = no must left and an edge still open: that head goes through the land door too, so its rounds count (REVIEW-VERDICT-MATCHES-MUSTS).
  const cleared = [...byPr.entries()].filter(([, v]) => v.last === 'pass' || v.last === 'warn');
  const fails = cleared.map(([, v]) => v.fails);
  const evals = win.filter((r): r is Extract<LedgerRow, { kind: 'r1-eval' }> => r.kind === 'r1-eval');
  const edges: Record<string, number> = {};
  for (const e of evals) for (const [k, n] of Object.entries(e.counts)) if (k !== 'core' && k !== 'requirement') edges[k] = (edges[k] ?? 0) + n;
  const judged = (edges.reject ?? 0) + (edges.scene ?? 0);
  const ratio = judged ? (edges.reject ?? 0) / judged : null;
  const land = landRows ? landStats(landRows.filter(r => typeof r.at === 'string' && Date.parse(r.at) >= since), gatedOpen) : null;
  return {
    at: now.toISOString(), window_days: p.metric.windowDays, cleared_prs: cleared.length,
    fail_rounds_p90: p90(fails), fail_rounds_max: fails.length ? Math.max(...fails) : null,
    over_target: cleared.filter(([, v]) => v.fails > p.metric.failRoundsP90Max).map(([pr]) => pr),
    r1_evaluations: evals.length, edges, edge_reject_ratio: ratio,
    edges_all_accepted_info: evals.length >= p.metric.edgeRejectInfoMinEvaluations && ratio === 0,
    pre_land_security_waits: land ? land.preLandSecurityWaits : null, pre_land_security_wait_rows: land ? land.securityWaitRows : null, edge_blocked_lands: land ? land.edgeBlockedLands : null,
  };
}

/** Recompute and write the status file (atomic rename) · best effort — a failed write is the caller's observation, never a verdict. */
export function writeR1Status(root: string, p: R1EvalPolicy, now: Date): R1Status {
  const landPath = join(root, p.metric.landLedger);
  const landRows = (() => {
    const { lines, truncated } = tailLines(landPath, p.metric.landLedgerTailBytes);
    if (!lines.length) return null;
    const out: Record<string, unknown>[] = [];
    for (const l of lines) { if (!l.trim()) continue; try { out.push(JSON.parse(l) as Record<string, unknown>); } catch { return null; } }
    // #46362 terra r1 #7: a tail that starts after the window start did not read the whole window — unmeasured (null), never a 0.
    const since = now.getTime() - p.metric.windowDays * 86_400_000;
    const first = out.find(r => typeof r.at === 'string' && Number.isFinite(Date.parse(r.at as string)));
    if (truncated && (!first || Date.parse(first.at as string) > since)) return null;
    return out;
  })();
  const status = r1Status(readR1Ledger(root, p), p, now, landRows);
  const path = join(root, p.status);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(status, null, 2)}\n`);
  renameSync(tmp, path);
  return status;
}

// ── what the hand reads ──────────────────────────────────────────────────────────────────────────────────────────

const short = (s: string, n = 160) => s.replace(/\s+/g, ' ').slice(0, n);
/** Nothing blocks this head any more: a new head would void the verdict / delegation and start another review (#46186 r9). */
export const STOP_PUSH = '⛔ 이 head 에서 push 를 멈춘다 — 새 head 는 이 판정·위임(DELEGATION waiver)을 무효화해 리뷰를 다시 부른다(#46186 r9) · 엣지 장면·작은 구현은 착지 뒤 새 칸으로';

/** REVIEW-SPLIT-FIRST-WHEN-MANY: when first-round cores exceed `splitFirstCores`, return the «나눠서 다시 내라» first-line advice
 *  and meaning-based groups (advisory only, never blocks). null = within limit. */
export function renderSplitFirstAdvice(e: Pick<R1Eval, 'core' | 'splitGroups'>, p: Pick<R1EvalPolicy, 'splitFirstCores' | 'splitFirstOverlap'>, tokenMin = 2): string | null {
  if (e.core.length <= p.splitFirstCores) return null;
  const groups = e.splitGroups?.length ? e.splitGroups : groupCoreFindings(e.core, p, tokenMin);
  const lines = [`나눠서 다시 내라 — 첫 라운드 핵심 ${e.core.length}건(>${p.splitFirstCores}건 · 제안 · 막지 않음): 고치기 전에 뜻이 같은 묶음으로 PR 을 나누세요`];
  groups.forEach((g, gi) => {
    lines.push(`  묶음 ${gi + 1} (${g.theme} · ${g.items.length}건):`);
    for (const it of g.items) lines.push(`    · C${it.index}. ${short(it.text)}`);
  });
  return lines.join('\n');
}

/** The r1 evaluation as the lines the hand reads (text mode) — what to fix here, what leaves the review rounds. */
export function renderR1Eval(e: R1Eval, p: R1EvalPolicy): string {
  const by = (d: EdgeDisposition) => e.edges.filter(x => x.disposition === d);
  const splitFirst = renderSplitFirstAdvice(e, p);
  const lines = [...(splitFirst ? [splitFirst] : []), `━━ r1 평가 (한 번 · PR 고정) — ${e.summary} ━━`];
  if (e.core.length) lines.push(`이 PR 에서 고칠 r1 코어 ${e.core.length} — 다음 라운드는 이 목록이 닫혔는지만 본다:`, ...e.core.map((c, k) => `  C${k + 1}. ${short(c.text)}${c.requirementReview ? ' ⚠ 요구사항 재검토(계약 변경 vs 시험 수정) — 수리 대신 결정: ' + p.requirementDoor : ''}`));
  else lines.push('r1 코어 0 — 리뷰 라운드 끝 · 착지 문(위임 판정 DELEGATION waiver)으로 간다', STOP_PUSH);
  if (by('scene').length) lines.push(`엣지 ${by('scene').length} — 리뷰 라운드 밖에서 장면으로 확인(합성 이벤트·시뮬 월드) · 빨강이면 그 엣지만 작은 구현:`, ...by('scene').map(x => `  · ${x.scene?.id} ← ${short(x.text, 120)}`));
  if (by('reject').length) lines.push(`리젝(과한 지적) ${by('reject').length} — 장면·FU·수리 없음:`, ...by('reject').map(x => `  · ${short(x.text, 120)} — ${x.reason}`));
  if (by('cell').length) lines.push(`새 칸 제안 ${by('cell').length} (이 PR 의 must 아님):`, ...by('cell').map(x => `  · ${short(x.text, 120)}`));
  if (by('post-land').length) lines.push(`보안 사후 ${by('post-land').length} — 착지 뒤 보안 창(security-review.yaml) · 착지 전 관문 아님`);
  if (e.splitSuggested) lines.push('분할 제안: 코어 작업이 split 크기(review-finding-triage.yaml split)를 넘는다 — 코어만 이 PR · 나머지 새 칸(제안 · 강제 아님)');
  return lines.join('\n');
}

export function renderR1Gate(g: R1Gate, modelVerdict: string, verdict: string): string {
  const lines = [`━━ r1 게이트 — r1 코어 열림 ${g.open.length} · 닫힘 ${g.closed.length} · 리뷰어 판정 ${modelVerdict} → ${verdict.toUpperCase()} ━━`];
  if (g.open.length) lines.push(...g.open.map(t => `  열림: ${short(t)}`));
  if (g.late.length) lines.push(`새 지적 ${g.late.length} — r1 코어 회귀가 아니라 막지 않는다:`, ...g.late.map(x => `  · [${x.disposition}${x.scene ? ` ${x.scene.id}` : ''}] ${short(x.text, 120)}`));
  if (!g.open.length) lines.push('r1 코어 전부 닫힘 — 착지 문으로 · 엣지 장면은 착지 뒤에도 된다(시뮬 → live)', STOP_PUSH);
  return lines.join('\n');
}

/** The PR comment for rejected edges (one per r1 evaluation · the marker lets the waiver judge read the dispositions). */
export function rejectComment(e: R1Eval): string | null {
  const rejected = e.edges.filter(x => x.disposition === 'reject');
  if (!rejected.length) return null;
  return [`[review-over-strict] [r1-eval] #${e.pr}@${e.head.slice(0, 12)} — r1 평가가 과한 엣지 ${rejected.length}건을 리젝한다(장면·FU·수리 없음 · graphs/policies/review-r1-eval.yaml).`,
    ...rejected.map((x, k) => `${k + 1}. [over-strict] ${short(x.text)} — ${x.reason}`)].join('\n');
}
