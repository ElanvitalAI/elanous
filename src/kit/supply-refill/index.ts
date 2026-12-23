// kit/supply-refill — DSP «supply-refill» organ (DSP-CONDUCTOR-QUEUE-PIN-REFILL · 0.4.12 P0).
//
// S: pipeline-check.yaml makes DSP the owner of the supply line (conductor_queue ≥ N · idle_hosts ≤ 0) and #45271 put that line
//    into DSP's KPIs as «계약 위반». 12-11 the conductor queue sat at 0 all day while the board held 1000+ yellow cells — Claude OP
//    refilled it by hand 6 times (pin files by hand → goal docs with ## CONTRACT → conductor ledger `verified` rows).
// C: DSP had no organ for the line: the supply watermark (kit/supply-watermark) only takes cells whose text already names a path,
//    and the measured lesson is that fleet goals WITHOUT target files land 0% (completed-without-changes) vs 44–70% with a pin.
// Q: how does DSP refill the queue itself, with pinned goals only?
// A: one tick = (1) the queue below N (pipeline-check line · live ledger count) and an idle host → (2) eligible cells (yellow ·
//    a priority tier (P0/P1 → P2 → unset · SUPPLY-CANDIDATE-TIER-WIDEN) · code · not landed on main in the window · no open PR · not in the conductor queue · not held by a writer) →
//    (3) the pin node: declared paths that exist on origin/main → high · else identifiers git-grepped on origin/main ⊕ cell-id
//    words in file names → a score → high/medium/low → (4) high/medium pins become goals (pin = starting point · +expand_files ·
//    ## CONTRACT) · one goal per file group · ≤ N − queue (≤ max_goals_per_tick) → (5) the conductor ledger rows · the pin store ·
//    the cell's «대상 경로:» line → (6) the ladder when high/medium cannot reach the line (12-11 19:20 «exhausted · low 40»):
//    (a) LLM pin promotion — a low cell's text ⊕ its candidate files → ONE brain question (policy routes · never GLM) → files
//    checked on origin/main → medium · (b) promotion refused/unanswered ⊕ allow_low_when_exhausted → the low pin's top candidates
//    with the expansion brief (≤ low_max_per_tick) · every grade ⊕ reason in the pin store and ledger (RefillResult.ladder).
//
// 세 얼굴: 관측 = RefillResult (status · queue · need · injected · per-cell skip reason · pins by confidence) → ledger.jsonl ⊕
//   latest.json under the policy store dir / 판단 근거 = graphs/policies/supply-refill.yaml ⊕ pipeline-check.yaml (N) / 수복과 인계 =
//   a busy conductor lock = `deferred` (next tick) · nothing pinnable = `exhausted` with the low-pin list (BRD split material) ·
//   the low pins stay in the pin store for a human or BRD.
import { cellDedupReason } from './cell-dedup.js';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { splitOf } from '../fleet-conductor/index.js';
import type { ChecklistItem } from '../../release-loop/checklist.js';
import { contractDocumentBlock, missingContractBlocks, parseGoalContract, type GoalContract } from '../goal-contract/index.js';
import { loadCellDoorPolicy, planCellNew } from '../cell-door/index.js';
import { testFileGap } from '../goal-contract/test-file-gap.js';
import { isHumanNeededCell } from '../supply-watermark/index.js';

export type PinConfidence = 'high' | 'medium' | 'low';

export interface RefillPolicy {
  readonly require_idle_host: boolean;
  readonly max_goals_per_tick: number;
  readonly author_max_per_tick: number;
  readonly cooldown_min: number;
  readonly budget_sec: number;
  /** SUPPLY-CANDIDATE-TIER-WIDEN: board priorities in tiers — tier 0 first; the next tier is authored in the same tick only while
   *  the goals so far stay under the line (N − queue). `unset_priority_as` names a cell with no priority inside a tier. */
  readonly priority_tiers: readonly (readonly string[])[];
  readonly unset_priority_as: string;
  readonly lookahead_boards: number;
  readonly main_window_days: number;
  readonly exclude_id_patterns: readonly string[];
  readonly human_text_pattern: string;
  readonly refire_after_h: number;
  readonly conductor_lock_stale_min: number;
  readonly goal_status_queued: readonly string[];
  readonly goal_status_live: readonly string[];
  /** SUPPLY-LIVE-FILES-DONE-HOLD: conductor rows whose `files` hold a file group (authoring `live-files` ⊕ the inject-lock clash) —
   *  in-flight rows only. A `done` row holds its files only while its PR is in the open-PR snapshot (files_held_done_while_pr_open) ·
   *  missing keys = the old rule (goal_status_live · done held forever — 12-12: 284 of 309 held files were done rows) */
  readonly files_held_statuses?: readonly string[];
  readonly files_held_done_while_pr_open?: boolean;
  /** … and only for this many hours from the row's `at` (a fleet PR stuck open longer no longer blocks supply · absent = no bound) */
  readonly files_held_done_max_h?: number;
  readonly pin: {
    readonly max_files: number; readonly expand_files: number; readonly accept: readonly PinConfidence[];
    readonly path_roots: readonly string[]; readonly path_exts: readonly string[];
    readonly terms_max: number; readonly term_min_len: number; readonly grep_hits_max: number;
    readonly name_word_min_len: number; readonly stop_words: readonly string[];
    readonly score_high: number; readonly score_medium: number; readonly skip_path_parts: readonly string[]; readonly never_pin: readonly string[];
  };
  readonly store: { readonly dir: string };
  readonly cell_ledger_line: boolean;
  readonly goal: {
    readonly title_tag: string; readonly default_world: string;
    readonly world_by_path: readonly { prefix: string; world: string }[];
    readonly rules: readonly string[];
    /** GOAL-LINT-TEST-FILE at authoring — existing sibling tests ⊕ one newFiles candidate when none ('' suffix = none) */
    readonly test_file: { readonly sibling_suffixes: readonly string[]; readonly new_candidate_suffix: string };
  };
  /** the authoring ladder (DSP-CONDUCTOR-QUEUE-PIN-REFILL · 12-11 19:20 «exhausted · low 40») — high/medium short → (a) LLM pin
   *  promotion of low cells → (b) low pins with the expansion brief */
  readonly ladder: {
    readonly candidates_max: number;
    readonly promote: {
      readonly enabled: boolean; readonly max_per_tick: number; readonly timeout_sec: number; readonly concurrency: number;
      /** LLM catalog route names tried in order (authoring = never GLM) */
      readonly brain_routes: readonly string[];
      readonly cell_text_max: number;
    };
    readonly allow_low_when_exhausted: boolean;
    readonly low_max_per_tick: number;
    readonly low_brief: readonly string[];
  };
}

const POLICY_URL = new URL('../../../graphs/policies/supply-refill.yaml', import.meta.url);

export function loadRefillPolicy(raw?: string): RefillPolicy {
  const p = parse(raw ?? readFileSync(POLICY_URL, 'utf8')) as RefillPolicy;
  const ints = p && [p.max_goals_per_tick, p.author_max_per_tick, p.cooldown_min, p.budget_sec, p.lookahead_boards, p.main_window_days, p.refire_after_h, p.conductor_lock_stale_min,
    p.pin?.max_files, p.pin?.expand_files, p.pin?.terms_max, p.pin?.term_min_len, p.pin?.grep_hits_max, p.pin?.name_word_min_len,
    p.pin?.score_high, p.pin?.score_medium];
  if (!p || !ints!.every(x => Number.isSafeInteger(x) && (x as number) >= 0) || !p.max_goals_per_tick || !p.pin.max_files
    || !Array.isArray(p.priority_tiers) || !p.priority_tiers.length || !p.priority_tiers.every(t => Array.isArray(t) && t.length && t.every(x => typeof x === 'string'))
    || typeof p.unset_priority_as !== 'string' || !p.unset_priority_as || !Array.isArray(p.exclude_id_patterns) || typeof p.human_text_pattern !== 'string' || !Array.isArray(p.pin.never_pin) || !Array.isArray(p.pin.accept) || !p.store?.dir || !p.goal?.default_world || !Array.isArray(p.goal.rules)
    || !Array.isArray(p.goal.test_file?.sibling_suffixes) || typeof p.goal.test_file?.new_candidate_suffix !== 'string') {
    throw new Error('invalid supply-refill policy (graphs/policies/supply-refill.yaml)');
  }
  const l = p.ladder;
  if (!l || !l.promote || ![l.candidates_max, l.low_max_per_tick, l.promote.max_per_tick, l.promote.timeout_sec, l.promote.cell_text_max, l.promote.concurrency].every(x => Number.isSafeInteger(x) && x >= 0)
    || typeof l.promote.enabled !== 'boolean' || typeof l.allow_low_when_exhausted !== 'boolean' || !Array.isArray(l.promote.brain_routes) || !Array.isArray(l.low_brief)) {
    throw new Error('invalid supply-refill policy ladder (graphs/policies/supply-refill.yaml)');
  }
  // authoring never rides GLM (대표 rule: review · authoring GLM 금지) — a GLM route in the ladder is a policy error, not a fallback
  if (l.promote.brain_routes.some(r => /glm|z-?ai/iu.test(r))) throw new Error('supply-refill ladder.promote.brain_routes: GLM is not an authoring brain');
  if ((p.files_held_statuses !== undefined && (!Array.isArray(p.files_held_statuses) || !p.files_held_statuses.every(x => typeof x === 'string')))
    || (p.files_held_done_while_pr_open !== undefined && typeof p.files_held_done_while_pr_open !== 'boolean')
    || (p.files_held_done_max_h !== undefined && !(Number.isFinite(p.files_held_done_max_h) && p.files_held_done_max_h > 0))) {
    throw new Error('invalid supply-refill policy files_held_* (graphs/policies/supply-refill.yaml)');
  }
  return p;
}

/** A conductor ledger row as the file hold reads it. */
export interface HoldRow { readonly status?: string; readonly files?: unknown; readonly pr?: unknown; readonly at?: unknown }

/** Pure (SUPPLY-LIVE-FILES-DONE-HOLD): the files conductor rows hold right now — rows in files_held_statuses (default goal_status_live)
 *  ⊕ (files_held_done_while_pr_open) `done` rows whose PR is still open, younger than files_held_done_max_h (row `at` · unreadable
 *  `at` = held). `openPrs` null = snapshot unreadable → open-PR test passes for every done row (never «nothing is open»).
 *  12-12: done rows of merged/closed/stuck PRs held their files forever → 228 promoted pins dropped as live-files. */
export function heldFiles(goals: Readonly<Record<string, HoldRow>> | null,
  policy: Pick<RefillPolicy, 'goal_status_live' | 'files_held_statuses' | 'files_held_done_while_pr_open' | 'files_held_done_max_h'>,
  openPrs: ReadonlySet<number> | null, nowMs: number = Date.now()): string[] {
  const statuses = policy.files_held_statuses ?? policy.goal_status_live;
  const holds = (g: HoldRow): boolean => {
    const st = g.status ?? '';
    if (statuses.includes(st)) return true;
    if (st !== 'done' || !policy.files_held_done_while_pr_open) return false;
    if (openPrs !== null && !(typeof g.pr === 'number' && openPrs.has(g.pr))) return false;
    const at = typeof g.at === 'string' ? Date.parse(g.at) : NaN;
    return policy.files_held_done_max_h === undefined || !Number.isFinite(at) || nowMs - at < policy.files_held_done_max_h * 3_600_000;
  };
  return Object.values(goals ?? {}).filter(holds).flatMap(g => Array.isArray(g.files) ? g.files : []).filter((f): f is string => typeof f === 'string');
}

// ── the pin node (deterministic · origin/main is the only ground) ─────────────────────────────────────────────────────────────

/** The repo view the pin node reads: origin/main's file set and a fixed-string grep over it (both from ONE git dir). */
export interface PinRepo {
  readonly tree: ReadonlySet<string>;
  /** term → files on origin/main containing it (fixed strings · ONE git grep for all terms) · null = grep failed */
  grepMany(terms: readonly string[]): ReadonlyMap<string, readonly string[]> | null;
}

export interface Pin {
  readonly cell: string;
  readonly files: readonly string[];
  readonly confidence: PinConfidence;
  /** declared paths the cell text names that are NOT on origin/main (lesson 2: never handed to the capsule as existing) */
  readonly missing: readonly string[];
  readonly why: string;
  /** hash of the cell text the pin was authored from — a cached pin is reused only for the same text */
  readonly textHash?: string;
  /** ranked files on origin/main the pin node saw (grep score ⊕ cell-id words in the path) — the ladder's material */
  readonly candidates?: readonly string[];
  /** how the goal's pin was reached: the pin node itself · LLM promotion (low → medium) · a low pin with the expansion brief */
  readonly ladder?: 'node' | 'promoted' | 'low-brief';
  /** why the ladder graded it so (pin store · ledger only — never quoted in the goal: a refused path must not read as a target) */
  readonly ladderWhy?: string;
}

const cellText = (c: ChecklistItem): string =>
  [c.title, c.body, c.doneCriterion, c.doneProof ? `${c.doneProof.universe} ${c.doneProof.command}` : '', ...(c.refs ?? []),
    ...(c.dataPointer?.paths ?? [])].filter(Boolean).join('\n');

/** Pure: the cell text a pin depends on (title · body · done · proof · refs · data pointer) as a short hash. */
export const cellTextHash = (c: ChecklistItem): string => createHash('sha256').update(cellText(c)).digest('hex').slice(0, 16);

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

/** Paths the cell text names (any root in the policy · known extension or a directory under a root). */
export function declaredPaths(c: ChecklistItem, policy: RefillPolicy): string[] {
  const roots = policy.pin.path_roots.map(escapeRe).join('|');
  const re = new RegExp(`(?<![\\w/.-])((?:${roots})[\\w./\\-\\[\\]@]+)`, 'gu');
  const out: string[] = [];
  for (const m of cellText(c).matchAll(re)) {
    const p = m[1]!.replace(/[./]+$/u, '');
    if (!p.split('/').includes('..') && !out.includes(p)) out.push(p);
  }
  return out;
}

export function usable(path: string, policy: RefillPolicy, hot: ReadonlySet<string>): boolean {
  if (hot.has(path) || policy.pin.never_pin.includes(path) || policy.pin.skip_path_parts.some(part => path.includes(part))) return false;
  if (!policy.pin.path_roots.some(r => path.startsWith(r))) return false;
  const ext = /\.([a-z0-9]+)$/u.exec(path)?.[1];
  return !!ext && policy.pin.path_exts.includes(ext) && !/\.test\.tsx?$/u.test(path);
}

/** Identifiers in the cell text worth grepping: camelCase · kebab-case (≥ 2 parts) · snake_case · longest first. */
export function pinTerms(c: ChecklistItem, policy: RefillPolicy): string[] {
  const text = [c.title, c.body, c.doneCriterion].filter(Boolean).join('\n');
  const raw = text.match(/[A-Za-z][a-z0-9]+(?:[A-Z][a-z0-9]+)+|[a-z][a-z0-9]+(?:-[a-z0-9]+)+|[a-z]+_[a-z0-9_]+/gu) ?? [];
  const stop = new Set(policy.pin.stop_words);
  return [...new Set(raw)].filter(t => t.length >= policy.pin.term_min_len && !stop.has(t.toLowerCase()) && !t.includes('/'))
    .sort((a, b) => b.length - a.length).slice(0, policy.pin.terms_max);
}

/** A low pin's candidate files: the grep-ranked files ⊕ files whose path holds the most cell-id words (≥ 1) · ≤ candidates_max. */
function lowCandidates(ranked: readonly string[], words: readonly string[], repo: PinRepo, policy: RefillPolicy, hot: ReadonlySet<string>): string[] {
  const max = policy.ladder.candidates_max;
  const out = ranked.slice(0, max);
  if (out.length >= max || !words.length) return out;
  const byName: [string, number][] = [];
  for (const f of repo.tree) {
    if (out.includes(f) || !usable(f, policy, hot)) continue;
    const lower = f.toLowerCase();
    const n = words.filter(w => lower.includes(w)).length;
    if (n) byName.push([f, n]);
  }
  byName.sort((a, b) => b[1] - a[1] || a[0].length - b[0].length || a[0].localeCompare(b[0]));
  return [...out, ...byName.slice(0, max - out.length).map(([f]) => f)];
}

/** The pin node — declared paths on origin/main first (high) · else grep ⊕ file-name score → confidence. Pure over `repo`. */
export function authorPin(c: ChecklistItem, repo: PinRepo, policy: RefillPolicy, hot: ReadonlySet<string>, hits?: ReadonlyMap<string, readonly string[]> | null): Pin {
  const declared = declaredPaths(c, policy);
  const existing = declared.filter(p => repo.tree.has(p) && usable(p, policy, hot));
  const missing = declared.filter(p => !repo.tree.has(p) && /\.[a-z0-9]+$/u.test(p) && ![...repo.tree].some(f => f.startsWith(p + '/')));
  if (existing.length) {
    return { cell: c.id, files: existing.slice(0, policy.pin.max_files), confidence: 'high', missing, why: `declared on origin/main: ${existing.length}`, textHash: cellTextHash(c) };
  }
  const score = new Map<string, number>();
  const words = c.id.toLowerCase().split('-').filter(w => w.length >= policy.pin.name_word_min_len && !policy.pin.stop_words.includes(w));
  const terms = pinTerms(c, policy);
  const found = hits === undefined ? repo.grepMany(terms) : hits;
  const used: string[] = [];
  for (const term of terms) {
    const files = (found?.get(term) ?? []).filter(f => usable(f, policy, hot));
    if (!files.length || files.length > policy.pin.grep_hits_max) continue;
    used.push(`${term}:${files.length}`);
    // a rare term is a stronger signal than a common one
    const weight = files.length <= 3 ? 3 : 2;
    for (const f of files) score.set(f, (score.get(f) ?? 0) + weight);
  }
  for (const f of score.keys()) {
    const lower = f.toLowerCase();
    score.set(f, score.get(f)! + words.filter(w => lower.includes(w)).length);
  }
  const ranked = [...score.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const top = ranked[0]?.[1] ?? 0;
  const confidence: PinConfidence = top >= policy.pin.score_high ? 'high' : top >= policy.pin.score_medium ? 'medium' : 'low';
  const files = confidence === 'low' ? [] : ranked.filter(([, s]) => s >= policy.pin.score_medium).slice(0, policy.pin.max_files).map(([f]) => f);
  const candidates = confidence === 'low' ? lowCandidates(ranked.map(([f]) => f), words, repo, policy, hot) : [];
  return { cell: c.id, files, confidence, missing, textHash: cellTextHash(c), ...(candidates.length ? { candidates } : {}),
    why: `grep ${used.join(' ') || 'none'} · top ${top}${declared.length ? ` · declared-missing ${missing.length}` : ''}` };
}

// ── the ladder (a): LLM pin promotion ───────────────────────────────────────────────────────────────────────────────────────

/** One promotion question: the cell (text) ⊕ its candidate files on origin/main. */
export interface PromoteAsk { readonly cell: string; readonly textHash: string; readonly prompt: string; readonly candidates: readonly string[] }

/** A recorded answer (pin store `promotion`) — ok = files the brain picked (unchecked) · else why it failed. */
export type PromoteAnswer =
  | { readonly ok: true; readonly route: string; readonly files: readonly string[]; readonly tests: readonly string[]; readonly world: string | null; readonly textHash: string }
  | { readonly ok: false; readonly route: string | null; readonly reason: string; readonly textHash: string };

/** The worlds a promotion may name (policy path rules ⊕ the default) — anything else falls back to worldOf. */
export const ladderWorlds = (policy: RefillPolicy): string[] => [...new Set([...policy.goal.world_by_path.map(r => r.world), policy.goal.default_world])];

export function promotePrompt(c: ChecklistItem, candidates: readonly string[], policy: RefillPolicy): string {
  const text = cellText(c);
  return [
    'You pick the files a code change starts from. Answer with ONE JSON object and nothing else:',
    `{"files": ["<1 to ${policy.pin.max_files} paths from CANDIDATES>"], "tests": ["<0 to 2 existing *.test.* paths next to those files, or none>"], "world": "<one of WORLDS>"}`,
    'Pick only paths listed in CANDIDATES (they exist on origin/main). If none fits, answer {"files": []}.',
    '', `CELL ${c.id}`, text.length > policy.ladder.promote.cell_text_max ? `${text.slice(0, policy.ladder.promote.cell_text_max)}…` : text,
    '', 'CANDIDATES', ...candidates, '', `WORLDS ${ladderWorlds(policy).join(' ')}`,
  ].join('\n');
}

/** Pure: the brain's text → files · tests · world (null = no JSON object with a files array). */
export function parsePromotion(text: string): { files: string[]; tests: string[]; world: string | null } | null {
  const m = /\{[\s\S]*\}/u.exec(text);
  if (!m) return null;
  try {
    const j = JSON.parse(m[0]) as { files?: unknown; tests?: unknown; world?: unknown };
    if (!Array.isArray(j.files)) return null;
    const strs = (v: unknown): string[] => Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').map(x => x.trim()).filter(Boolean) : [];
    return { files: strs(j.files), tests: strs(j.tests), world: typeof j.world === 'string' ? j.world.trim() : null };
  } catch { return null; }
}

/** Pure: an ok answer checked against origin/main → a medium pin · or the reason it is refused (never trusted unchecked). */
export function promotedPin(base: Pin, a: PromoteAnswer, repo: PinRepo, policy: RefillPolicy, hot: ReadonlySet<string>): { pin: Pin; tests: string[]; world: string | null } | { refused: string } {
  if (!a.ok) return { refused: a.reason };
  if (a.textHash !== base.textHash) return { refused: 'stale-answer (cell text changed)' };
  const files = [...new Set(a.files)];
  if (!files.length) return { refused: 'brain picked no file' };
  if (files.length > policy.pin.max_files) return { refused: `brain picked ${files.length} > ${policy.pin.max_files} files` };
  const off = files.filter(f => !repo.tree.has(f) || !usable(f, policy, hot));
  if (off.length) return { refused: `not on origin/main or not pinnable: ${off.join(' · ')}` };
  const tests = [...new Set(a.tests)].filter(t => repo.tree.has(t) && /\.test\.[a-z]+$/u.test(t));
  const world = a.world && ladderWorlds(policy).includes(a.world) ? a.world : null;
  return { pin: { ...base, files, confidence: 'medium', ladder: 'promoted', why: `llm-promote ${a.route} (low → medium · origin/main ✓ ${files.length}) · node ${base.why}` }, tests, world };
}

// ── eligibility ───────────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface BoardSlice { readonly version: string; readonly items: readonly ChecklistItem[] }

export interface RefillExclusions {
  /** origin/main subjects ⊕ bodies inside main_window_days (one git log) · null = unreadable → the tick is `unknown` (never «nothing landed») */
  readonly mainLog: string | null;
  /** cell ids named by open PRs (one PR list) · null = unreadable → `unknown` (never «no open PR») */
  readonly openPrCells: ReadonlySet<string> | null;
  /** cell ids with a live conductor ledger row (queued · placed · done) */
  readonly conductorLive: ReadonlySet<string>;
  /** cell ids this organ injected inside refire_after_h */
  readonly recentlyInjected: ReadonlySet<string>;
  /** files held by conductor rows (heldFiles · SUPPLY-LIVE-FILES-DONE-HOLD) — the same set the inject lock refuses on. Known at authoring, a clash
   *  is skipped as `live-files` and the tick moves on (to the next cell · the next tier) instead of losing the goal at the lock
   *  (12-11 23:51: high 3 · medium 2 → 1 injected; TRAIN-CLASSIFY-RED-SAME-SIG-CULPRIT promoted and refused at the lock every tick) */
  readonly liveFiles?: readonly string[];
}

/** The cell's priority tier (index into policy.priority_tiers) · -1 = no tier (skipped as `priority`). */
export function priorityTier(c: Pick<ChecklistItem, 'priority'>, policy: RefillPolicy): number {
  const p = c.priority?.trim() || policy.unset_priority_as;
  return policy.priority_tiers.findIndex(t => t.includes(p));
}

export type SkipReason = 'not-yellow' | 'priority' | 'kind' | 'excluded-id' | 'human' | 'writer' | 'held-predecessor' | 'landed-on-main'
  | 'open-pr' | 'in-conductor' | 'recently-injected' | 'no-done';

export function skipReason(c: ChecklistItem, closed: ReadonlySet<string>, ex: RefillExclusions & { mainLog: string; openPrCells: ReadonlySet<string> }, policy: RefillPolicy): SkipReason | null {
  if (c.status !== 'yellow' || c.disposition) return 'not-yellow';
  if (priorityTier(c, policy) < 0) return 'priority';
  if ((c.dispatchKind ?? 'code') !== 'code' || c.kind === 'postpub') return 'kind';
  if (policy.exclude_id_patterns.some(p => new RegExp(p, 'u').test(c.id))) return 'excluded-id';
  if (isHumanNeededCell(c) || new RegExp(policy.human_text_pattern, 'iu').test([c.title, c.body, c.doneCriterion].filter(Boolean).join('\n'))) return 'human';
  const duplicate = cellDedupReason(c, ex);
  if (duplicate === 'writer') return duplicate;
  if (!(c.predecessors ?? []).every(id => closed.has(id))) return 'held-predecessor';
  if (!c.doneCriterion?.trim() && !c.title.trim()) return 'no-done';
  if (duplicate) return duplicate;
  if (ex.conductorLive.has(c.id) || splitOf(c)) return 'in-conductor';
  if (ex.recentlyInjected.has(c.id)) return 'recently-injected';
  return null;
}

// ── goal document ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

const oneLine = (s: string | undefined, n: number): string => {
  const t = (s ?? '').replace(/\s+/gu, ' ').trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
};

export function worldOf(c: ChecklistItem, files: readonly string[], policy: RefillPolicy): string {
  const dev = (c.contract as GoalContract | undefined)?.sim?.device;
  if (dev) return dev;
  for (const f of files) for (const r of policy.goal.world_by_path) if (f.startsWith(r.prefix)) return r.world;
  return policy.goal.default_world;
}

/** Keep a complete board contract, or pin its fallback proof to the selected existing or proposed test. */
export function goalContractOf(c: ChecklistItem, world: string, testFile?: string): GoalContract {
  if (c.contract) {
    const r = parseGoalContract(c.contract);
    if ('value' in r && !r.legacy && !missingContractBlocks(r.value).length) return r.value;
  }
  return planCellNew({
    id: c.id, world,
    claims: [oneLine(c.doneCriterion || c.title, 400)],
    edges: ['완료 조건 밖의 입력은 지금 main 과 같은 결과를 낸다'],
    proofs: testFile ? [`test:${testFile}`] : undefined,
    universeUsesScene: !testFile,
    universeEvent: `${c.id} 의 완료 조건을 일으키는 합성 이벤트를 시험 우주(임시 --config-dir)의 실제 처리 함수에 넣는다`,
    proofBudget: { scenes_max: 4, seeds: 3 },
  }, loadCellDoorPolicy()).contract;
}

/** The test files a goal declares next to its pin: none needed · existing siblings on origin/main · else one new candidate. */
export interface PinTests { readonly existing: readonly string[]; readonly newFile: string | null }

const TEST_FILE = /\.test\.[a-z]+$/u;
const CODE_FILE = /^(?:src|apps)\/.+\.(?:ts|tsx|js|jsx|mjs|cjs)$/u;

/**
 * Pure: the pin's tests (GOAL-LINT-TEST-FILE at authoring). A pin that already names a *.test.* or holds no src/apps code needs
 * none · else every code pin file's siblings `<dir>/<name><suffix>` on origin/main · none → `<first code pin dir>/<cell id
 * lower-kebab><new_candidate_suffix>` (or that file when it already exists on main).
 */
export function pinTests(cellId: string, files: readonly string[], tree: ReadonlySet<string>, policy: RefillPolicy, missing: readonly string[] = []): PinTests {
  // the newFiles line carries pin.missing — the launch lint counts those as code too
  const code = [...files, ...missing].filter(f => CODE_FILE.test(f) && !f.endsWith('.d.ts'));
  if (!code.length || files.some(f => TEST_FILE.test(f))) return { existing: [], newFile: null };
  const existing: string[] = [];
  for (const f of code) {
    const stem = f.replace(/\.[a-z0-9]+$/u, '');
    for (const suffix of policy.goal.test_file.sibling_suffixes) {
      const t = `${stem}${suffix}`;
      if (tree.has(t) && !existing.includes(t)) existing.push(t);
    }
  }
  if (existing.length) return { existing, newFile: null };
  const suffix = policy.goal.test_file.new_candidate_suffix;
  if (!suffix) return { existing, newFile: null };
  const dir = code[0]!.slice(0, code[0]!.lastIndexOf('/'));
  const kebab = cellId.toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '');
  if (!kebab) return { existing, newFile: null };
  const t = `${dir}/${kebab}${suffix}`;
  return tree.has(t) ? { existing: [t], newFile: null } : { existing, newFile: t };
}

export interface RefillGoal {
  readonly id: string; readonly cell: string; readonly version: string; readonly priority: string;
  readonly title: string; readonly done: string; readonly world: string; readonly files: readonly string[];
  readonly confidence: PinConfidence; readonly goal: string; readonly contract: GoalContract;
  readonly ladder: 'node' | 'promoted' | 'low-brief';
}

/** `tests` omitted = the goal as before GOAL-LINT-TEST-FILE at authoring (no test lines) — the OLD shape the scene measures. */
export function buildRefillGoal(c: ChecklistItem, version: string, pin: Pin, policy: RefillPolicy, tests?: PinTests, world0?: string | null): RefillGoal {
  const world = (!(c.contract as GoalContract | undefined)?.sim?.device && world0) || worldOf(c, pin.files, policy);
  const brief = pin.ladder === 'low-brief' ? policy.ladder.low_brief.map(l => l.replace('{expand}', String(policy.pin.expand_files))) : [];
  const testFile = pin.files.find(f => TEST_FILE.test(f)) ?? tests?.existing[0] ?? tests?.newFile ?? undefined;
  const contract = goalContractOf(c, world, testFile);
  const done = oneLine(c.doneCriterion || c.title, 1200);
  // lesson 2: a path the cell names that is not on origin/main is never quoted as existing — it moves to the newFiles line
  let body = c.body ?? '';
  for (const p of pin.missing) body = body.split(p).join(`‹신설: ${p.split('/').pop()}›`);
  // an unset priority stays unset (policy unset_priority_as) — never recorded as P1 (the conductor places unknown priorities last)
  const priority = c.priority?.trim() || policy.unset_priority_as;
  const title = `[OP] ${c.id} — ${oneLine(c.title, 140)} (${version} ${priority} · ${policy.goal.title_tag})`;
  const goal = [
    title, '',
    '## SCQA', '',
    `S. 보드 ${version} 노랑 칸 ${c.id}(주인 ${c.owner ?? '없음'}): ${oneLine(body || c.title, 1600)}`,
    `C. 칸이 노랑으로 남아 있다(main ${policy.main_window_days}일 커밋·열린 PR·지휘자 큐에 이 id 없음 · DSP supply-refill 자동 확인).`,
    'Q. 아래 바꿀 파일에서 출발해 완료 조건을 만족시키는 가장 작은 변경은?',
    'A. 재현을 RED 로 남기고 바꿀 파일을 최소로 고친 뒤 같은 PR의 장면으로 증명한다.',
    '장면이 이미 main에 있으면 새 장면 대신 그 장면에 이번 완료 조건의 확인 줄을 더한다. 완료 조건 줄마다 독립적인 장면 확인 한 줄을 넣는다.',
    'PR 본문에 «완료 조건 줄 → 장면의 확인» 표와 고침을 빼고 실행했을 때의 빨강 출력 줄을 적고 고침을 복원한다.', '',
    `## 바꿀 파일 (origin/main 실재 · pin ${pin.confidence} · ${pin.why})`, '',
    pin.files.join(' · '),
    ...(pin.missing.length ? [`newFiles(신설 후보 · 저장소에 아직 없음 · 칸 본문이 이름만 적음): ${pin.missing.join(' · ')}`] : []),
    ...(tests?.existing.length ? [`시험 파일(origin/main 실재 · 바꿀 파일 옆 · 같이 고친다): ${tests.existing.join(' · ')}`] : []),
    ...(tests?.newFile ? [`newFiles(시험 신설 후보 · 바꿀 파일 옆에 시험이 없다 · RED→GREEN 을 여기에): ${tests.newFile}`] : []),
    `바꿀 파일은 출발점이다(고정 목록 아님) — 배선에 필요하면 기존 파일을 최대 ${policy.pin.expand_files}개 더 고친다(PR 본문 «범위 확장: <경로> · 이유»). ⛔ «범위 밖» 을 이유로 변경 0 으로 끝내지 않는다.`,
    ...(brief.length ? ['', '## 낮은 확신 pin — 확장 브리프', '', ...brief.map(b => `- ${b}`)] : []), '',
    '## 완료 조건', '', done, '',
    '## 규칙', '', ...policy.goal.rules.map(r => `- ${r.replaceAll('{cell}', c.id)}`), '',
    contractDocumentBlock(contract), '',
  ].join('\n');
  return { id: c.id, cell: c.id, version, priority, title: title.slice(0, 200), done, world, files: pin.files, confidence: pin.confidence, goal, contract, ladder: pin.ladder ?? 'node' };
}

// ── the tick ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface RefillObservation {
  /** live conductor queue (ledger rows in goal_status_queued) · null = ledger unreadable */
  readonly queue: number | null;
  /** the supply line N (pipeline-check.yaml) · null = policy unreadable */
  readonly need: number | null;
  /** idle hosts from the last pipeline-check reading · null = no fresh reading */
  readonly idleHosts: number | null;
  /** the first pass of a tick whose brain will answer this tick's pending promotions: a tier with pending promotions is the last
   *  tier this pass reaches — the second pass (answers recorded) places a promotable P0/P1 cell before any lower tier widens
   *  (SUPPLY-CANDIDATE-TIER-WIDEN review r2) */
  readonly holdLowerTiersOnPending?: boolean;
  /** scene goals an earlier pass of the same tick already placed — both passes share one scene cap */
  readonly scenesPlaced?: number;
}

export interface RefillPorts {
  boards(): readonly BoardSlice[];
  exclusions(): RefillExclusions;
  repo(): PinRepo;
  hot(): ReadonlySet<string>;
  /** monotonic ms (the authoring budget) */
  clock(): number;
  /** The conductor verifies the authored document before the candidate can count toward a tier or enter the ledger. */
  verify?(goal: RefillGoal): readonly string[];
  /** a cell that asks only for its proof scene — its goal is no feature supply */
  isScene?(id: string): boolean;
  /** write the goals as conductor `verified` rows · re-counts the queue under the lock and stops at `need` (a second writer) */
  inject(goals: readonly RefillGoal[], need: number): { ok: true; injected: readonly string[] } | { ok: false; busy: string };
  /** record pins (all confidences) ⊕ which ones were injected ⊕ which ones the authoring lint refused (cell → finding) */
  recordPins(pins: readonly Pin[], injected: readonly string[], lintRefused?: Readonly<Record<string, string>>): void;
  /** A recent failure is skipped. An expired failure retries after fresh cells in the same tier. */
  cooldown?(cell: ChecklistItem, liveFiles: readonly string[]): 'skip' | 'retry' | undefined;
  recordCooldown?(entries: readonly { pin: Pin; reason: 'live-files' | 'same-files' | 'goal-lint' | 'low' }[]): void;
  /** write the cell's «대상 경로:» line (high/medium pins that were injected) */
  ledgerLine(version: string, cell: ChecklistItem, files: readonly string[]): void;
  /** the ladder's recorded LLM answer for a low cell (pin store · same text · inside refire_after_h) · undefined = not asked yet ·
   *  port absent = no promotion (rung (a) off) */
  promotion?(cell: string, textHash: string): PromoteAnswer | undefined;
}

/** What the ladder did this tick (ledger · latest.json): every low cell's grade and reason. */
export interface LadderResult {
  readonly promoted: readonly string[];
  readonly lowBrief: readonly string[];
  /** low cells whose LLM answer is not recorded yet — the live tick asks them (≤ promote.max_per_tick) and runs once more */
  readonly pending: readonly PromoteAsk[];
  /** cell → why it stayed out (promotion refused · low cap · no candidate · same files · goal lint) */
  readonly out: Readonly<Record<string, string>>;
}

export interface RefillResult {
  /** Supervisor classification is independent of the queue action (idle-host gating can be off). */
  readonly alarm?: 'unknown-signal';
  readonly status: 'above-line' | 'no-idle-host' | 'unknown' | 'filled' | 'partial' | 'exhausted' | 'deferred' | 'promote-pending';
  readonly queue: number | null;
  readonly need: number | null;
  readonly idleHosts: number | null;
  readonly injected: readonly string[];
  readonly pins: Readonly<Record<PinConfidence, number>>;
  readonly skipped: Readonly<Record<string, number>>;
  readonly reason: string;
  /** goals the launch door's test-file lint would refuse — never injected (cell → finding) */
  readonly lintRefused?: Readonly<Record<string, string>>;
  readonly ladder?: LadderResult;
  /** SUPPLY-CANDIDATE-TIER-WIDEN: per priority tier — eligible candidates · cells authored · goals made · reached this tick */
  readonly tiers?: readonly { readonly tier: string; readonly candidates: number; readonly authored: number; readonly goals: number; readonly reached: boolean }[];
}

const overlaps = (a: string, b: string): boolean => a === b || a.startsWith(b + '/') || b.startsWith(a + '/');

export function refillTick(o: RefillObservation, policy: RefillPolicy, ports: RefillPorts): RefillResult {
  const base = { queue: o.queue, need: o.need, idleHosts: o.idleHosts, injected: [] as string[], pins: { high: 0, medium: 0, low: 0 }, skipped: {} as Record<string, number>, lintRefused: {} as Record<string, string> };
  if (o.queue === null || o.need === null) return { ...base, status: 'unknown', reason: `unobservable: ${o.queue === null ? 'conductor ledger' : 'pipeline-check supply line'}` };
  if (o.queue >= o.need) return { ...base, status: 'above-line', reason: `queue ${o.queue} ≥ ${o.need}` };
  if (policy.require_idle_host && !(o.idleHosts && o.idleHosts > 0)) return { ...base, status: 'no-idle-host', reason: `queue ${o.queue} < ${o.need} but idle_hosts ${o.idleHosts ?? '?'}` };
  const want = Math.min(o.need - o.queue, policy.max_goals_per_tick);
  const boards = ports.boards();
  const closed = new Set(boards.flatMap(b => b.items.filter(c => c.status === 'green' || c.status === 'done').map(c => c.id)));
  const ex0 = ports.exclusions();
  if (ex0.mainLog === null || ex0.openPrCells === null) {
    return { ...base, status: 'unknown', reason: `unobservable: ${ex0.mainLog === null ? 'origin/main log' : 'open PR list'} — no injection on a blind exclusion` };
  }
  const ex = { ...ex0, mainLog: ex0.mainLog, openPrCells: ex0.openPrCells };
  // SUPPLY-CANDIDATE-TIER-WIDEN: tier, then the priority's place inside its tier, then board order (12-11 23:50: every P0/P1 cell
  // was spent — 0 fresh — while 267 P2/unset cells passed every other filter; the tick never looked past P0/P1)
  const rank = (c: ChecklistItem): number => {
    const t = priorityTier(c, policy);
    return t * 1000 + policy.priority_tiers[t]!.indexOf(c.priority?.trim() || policy.unset_priority_as);
  };
  const cands = boards.flatMap((b, bi) => b.items.map((c, ii) => ({ c, version: b.version, bi, ii, tier: 0 })))
    .filter(({ c }) => {
      const why = skipReason(c, closed, ex, policy);
      if (why) base.skipped[why] = (base.skipped[why] ?? 0) + 1;
      return !why;
    })
    .map(x => ({ ...x, tier: priorityTier(x.c, policy) }))
    .sort((a, b) => rank(a.c) - rank(b.c) || a.bi - b.bi || a.ii - b.ii);
  const tierLabel = (t: number) => policy.priority_tiers[t]!.join('/');
  const tierRows = policy.priority_tiers.map((_, t) => ({ tier: tierLabel(t), candidates: cands.filter(x => x.tier === t).length, authored: 0, goals: 0, reached: false }));
  const hot = ports.hot();
  const repo = ports.repo();
  const busy: string[] = [];
  const liveFiles = ex0.liveFiles ?? [];
  const onLive = (files: readonly string[]) => files.some(f => liveFiles.some(b => overlaps(b, f)));
  const pins: Pin[] = [];
  const cooled: { pin: Pin; reason: 'live-files' | 'same-files' | 'goal-lint' | 'low' }[] = [];
  const ladderLivePins = new Map<string, Pin>();
  const goals: { goal: RefillGoal; cell: ChecklistItem }[] = [];
  // Only implementation goals fill the line. A scene goal rides along under its own cap of the same size.
  const isScene = (id: string) => ports.isScene?.(id) ?? false;
  const scenes = () => goals.filter(g => isScene(g.goal.id)).length;
  const supplied = () => goals.length - scenes();
  const sceneFull = (id: string) => isScene(id) && (o.scenesPlaced ?? 0) + scenes() >= policy.max_goals_per_tick;
  const seen = new Set<string>();
  let authored = 0;
  const lows: { c: ChecklistItem; version: string; pin: Pin; tier: number }[] = [];
  // the ladder (per tier, after that tier's pin pass) — high/medium short of the line: (a) a recorded LLM promotion (checked on origin/main) → medium · (b) the promotion
  // failed (or rung (a) is off) and allow_low_when_exhausted → the low pin's top candidates with the expansion brief (≤ low cap)
  const ladder = { promoted: [] as string[], lowBrief: [] as string[], pending: [] as PromoteAsk[], out: {} as Record<string, string> };
  const goalGap = (goal: RefillGoal): string | null => {
    const testGap = testFileGap(goal.goal, goal.files);
    if (testGap) return testGap;
    const errors = ports.verify?.(goal);
    return errors?.length ? errors.join(' · ') : null;
  };
  const promoteOn = policy.ladder.promote.enabled && !!ports.promotion;
  const tryGoal = (c: ChecklistItem, version: string, pin: Pin, tests: PinTests, world: string | null): string | null => {
    if (onLive(pin.files)) {
      // Prefer the promoted pin if the low brief also clashes.
      if (!ladderLivePins.has(c.id)) ladderLivePins.set(c.id, pin);
      return 'live-files';
    }
    if (pin.files.some(f => busy.some(b => overlaps(b, f)))) return 'same-files';
    const goal = buildRefillGoal(c, version, pin, policy, tests, world);
    const gap = goalGap(goal);
    if (gap) { base.lintRefused[c.id] = gap; base.skipped['goal-lint'] = (base.skipped['goal-lint'] ?? 0) + 1; return `goal-lint: ${gap}`; }
    busy.push(...pin.files);
    goals.push({ goal, cell: c });
    return null;
  };
  const climb = (tierLows: typeof lows): void => { for (const { c, version, pin, tier } of tierLows) {
    if (supplied() >= want) break;
    if (sceneFull(c.id)) continue;
    if (pin.confidence !== 'low') continue;   // a high/medium pin with no usable file is not ladder material
    const cand = pin.candidates ?? [];
    if (!cand.length) { ladder.out[c.id] = 'no-candidate'; continue; }
    let refused: string | null = promoteOn ? null : 'promotion off';
    if (promoteOn) {
      const a = ports.promotion!(c.id, pin.textHash ?? cellTextHash(c));
      if (!a) {
        if (ladder.pending.length < policy.ladder.promote.max_per_tick) ladder.pending.push({ cell: c.id, textHash: pin.textHash ?? cellTextHash(c), prompt: promotePrompt(c, cand, policy), candidates: cand });
        ladder.out[c.id] = 'promote-pending';
        continue;
      }
      const p = promotedPin(pin, a, repo, policy, hot);
      if ('pin' in p) {
        // the brain's own test picks (checked on main) · else the pin node's sibling/newFiles rule
        const tests = p.tests.length ? { existing: p.tests, newFile: null } : pinTests(c.id, p.pin.files, repo.tree, policy, pin.missing);
        const why = tryGoal(c, version, p.pin, tests, p.world);
        if (!why) { tierRows[tier]!.goals++; ladder.promoted.push(c.id); base.pins.low--; base.pins.medium++; pins[pins.findIndex(x => x.cell === c.id)] = p.pin; continue; }
        refused = `promoted but ${why}`;
      } else refused = `promotion refused: ${p.refused}`;
    }
    if (!policy.ladder.allow_low_when_exhausted) { ladder.out[c.id] = `${refused} · low not allowed`; continue; }
    if (ladder.lowBrief.length >= policy.ladder.low_max_per_tick) { ladder.out[c.id] = `${refused} · low cap ${policy.ladder.low_max_per_tick}`; continue; }
    const low: Pin = { ...pin, files: cand.slice(0, policy.pin.max_files), ladder: 'low-brief', ladderWhy: refused ?? 'promotion off', why: `low-brief · node ${pin.why}` };
    const why = tryGoal(c, version, low, pinTests(c.id, low.files, repo.tree, policy, pin.missing), null);
    if (why) { ladder.out[c.id] = `${refused} · low ${why}`; continue; }
    tierRows[tier]!.goals++;
    ladder.lowBrief.push(c.id);
    pins[pins.findIndex(x => x.cell === c.id)] = low;
  } };
  // one tier at a time (SUPPLY-CANDIDATE-TIER-WIDEN): tier n+1 is grepped and authored only when tier n left the goals under the
  // line — its own author budget (author_max_per_tick) and wall budget (budget_sec), so a tier of unpinnable cells never starves
  // the tier behind it and a tier that is never needed costs nothing (12-11 dry run: all three tiers in ONE grep = past budget_sec,
  // 0 authored)
  for (let t = 0; t < policy.priority_tiers.length && supplied() < want; t++) {
    const row = tierRows[t]!;
    const freshCandidates: typeof cands = [];
    const retries: typeof cands = [];
    for (const candidate of cands) {
      if (candidate.tier !== t) continue;
      const cooldown = ports.cooldown?.(candidate.c, liveFiles);
      if (cooldown === 'skip') base.skipped.cooldown = (base.skipped.cooldown ?? 0) + 1;
      else if (cooldown === 'retry') retries.push(candidate);
      else freshCandidates.push(candidate);
    }
    const inTier = [...freshCandidates, ...retries];
    if (!inTier.length) continue;
    row.reached = true;
    const started = ports.clock();
    // fast authoring: the terms of every cell this tier may author → ONE grep (12-11: one git call per cell per term = 1 h, no result)
    // no pin cache: every tick re-authors from the current origin/main (tree ⊕ contents) and the current cell text
    const fresh = new Set<string>();
    const toAuthor = inTier.filter(({ c }) => !seen.has(c.id) && !fresh.has(c.id) && (fresh.add(c.id), true)).slice(0, policy.author_max_per_tick).map(({ c }) => c);
    // the same «usable declared path» rule authorPin uses — a cell naming only hot/test files still gets its terms grepped
    const hits = repo.grepMany([...new Set(toAuthor.flatMap(c => declaredPaths(c, policy).some(p => repo.tree.has(p) && usable(p, policy, hot)) ? [] : pinTerms(c, policy)))]);
    for (const { c, version, tier } of inTier) {
      if (supplied() >= want) break;
      if (seen.has(c.id) || sceneFull(c.id)) continue;
      seen.add(c.id);
      if (row.authored >= policy.author_max_per_tick || ports.clock() - started > policy.budget_sec * 1000) break;
      const pin = authorPin(c, repo, policy, hot, hits);
      authored++;
      row.authored++;
      pins.push(pin);
      base.pins[pin.confidence]++;
      if (!policy.pin.accept.includes(pin.confidence) || !pin.files.length) { lows.push({ c, version, pin, tier }); continue; }
      if (onLive(pin.files)) { cooled.push({ pin, reason: 'live-files' }); base.skipped['live-files'] = (base.skipped['live-files'] ?? 0) + 1; continue; }
      // same file group → one goal (the first by priority · board order)
      if (pin.files.some(f => busy.some(b => overlaps(b, f)))) { cooled.push({ pin, reason: 'same-files' }); base.skipped['same-files'] = (base.skipped['same-files'] ?? 0) + 1; continue; }
      const goal = buildRefillGoal(c, version, pin, policy, pinTests(c.id, pin.files, repo.tree, policy, pin.missing));
      // the launch door's own rule (fleet batch «goal lint (test-file)») run here — a goal it would refuse never enters the queue
      const gap = goalGap(goal);
      if (gap) { base.skipped['goal-lint'] = (base.skipped['goal-lint'] ?? 0) + 1; base.lintRefused[c.id] = gap; cooled.push({ pin, reason: 'goal-lint' }); continue; }
      busy.push(...pin.files);
      goals.push({ goal, cell: c });
      row.goals++;
    }
    // this tier's ladder before the next tier (a promotable P0/P1 low cell goes in ahead of any P2 pin)
    if (supplied() < want) climb(lows.filter(x => x.tier === t));
    if (o.holdLowerTiersOnPending && ladder.pending.length) break;
  }
  for (const why of Object.values(ladder.out)) for (const k of ['same-files', 'live-files']) if (why.includes(k)) base.skipped[k] = (base.skipped[k] ?? 0) + 1;
  for (const { c, pin } of lows) {
    if (ladder.pending.some(p => p.cell === c.id) || goals.some(g => g.cell.id === c.id)) continue;
    const why = ladder.out[c.id] ?? '';
    const livePin = ladderLivePins.get(c.id);
    cooled.push(livePin ? { pin: livePin, reason: 'live-files' }
      : { pin, reason: why.includes('same-files') ? 'same-files' : 'low' });
  }
  ports.recordCooldown?.(cooled);
  const ladderTail = (lows.length ? ` · ladder promoted ${ladder.promoted.length} · low-brief ${ladder.lowBrief.length} · pending ${ladder.pending.length}` : '')
    + ` · tiers ${tierRows.filter(r => r.reached).map(r => `${r.tier} ${r.candidates}→${r.authored}→${r.goals}`).join(' · ')}`;
  const tiers = tierRows.map(r => ({ ...r }));
  if (!goals.length) {
    ports.recordPins(pins, [], base.lintRefused);
    const status = ladder.pending.length ? 'promote-pending' : 'exhausted';
    return { ...base, ladder, tiers, status, reason: `queue ${o.queue} < ${o.need} · no pinnable cell (candidates ${cands.length} · authored ${authored} · low ${base.pins.low}${Object.keys(base.lintRefused).length ? ` · goal-lint ${Object.keys(base.lintRefused).length}` : ''})${ladderTail}` };
  }
  const w = ports.inject(goals.map(g => g.goal), o.need);
  if (!w.ok) {
    ports.recordPins(pins, [], base.lintRefused);
    return { ...base, ladder, tiers, status: 'deferred', reason: `conductor ledger busy: ${w.busy}` };
  }
  ports.recordPins(pins, w.injected, base.lintRefused);
  if (policy.cell_ledger_line) {
    // a low-brief pin is a guess — never written as the cell's «대상 경로:» (the next tick would read it as a declared, high pin)
    for (const g of goals) if (w.injected.includes(g.goal.id) && g.goal.ladder !== 'low-brief') ports.ledgerLine(g.goal.version, g.cell, g.goal.files);
  }
  const after = o.queue + w.injected.filter(id => !isScene(id)).length;
  return { ...base, ladder, tiers, injected: w.injected, status: after >= o.need ? 'filled' : 'partial',
    reason: `queue ${o.queue} → ${after} (line ${o.need}) · injected ${w.injected.length} · authored ${authored}${ladderTail}` };
}

export function formatRefill(r: RefillResult): string {
  return `supply refill · ${r.status} · 큐 ${r.queue ?? '?'}/${r.need ?? '?'} · 빈 호스트 ${r.idleHosts ?? '?'} · 주입 ${r.injected.length}`
    + ` · pin 높음 ${r.pins.high}·중간 ${r.pins.medium}·낮음 ${r.pins.low}`
    + (r.ladder && (r.ladder.promoted.length || r.ladder.lowBrief.length || r.ladder.pending.length) ? ` · 사다리 승급 ${r.ladder.promoted.length}·낮음주입 ${r.ladder.lowBrief.length}·대기 ${r.ladder.pending.length}` : '')
    + (r.alarm ? ` · alarm: ${r.alarm}` : '')
    + ` · ${r.reason}`;
}
