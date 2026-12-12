// FLEET-GOAL-AUTO-DECOMPOSE (0.4.5 P0 · 대표 12-04 05:29 «큰 기능 칸은 시작하기 전 알아서 쪼개는 게 좋지 않나요?») — pure core.
//
// S: 12-04 night the codex fleet finished small, crisp goals (13 main-red fixes · 34 sim scenes) but every big feature cell failed
//    2–4 tries (chain-cut refactors 1/8 · «needs design» · tool cap · partial PRs pushed and abandoned).
// C: `eln fleet batch` launched a five-module migration exactly like a one-line fix — nothing measured a goal before a child got it,
//    and a cell with open questions went to a child that could only stop and ask.
// Q: how does every goal get measured, a big one split into sub-cells a child finishes in one session, and an open question go to
//    a person — before any child starts?
// A: graphs/work/goal-decompose.yaml over this core: sizeGoal (radius ⊕ done-when clauses ⊕ open questions ⊕ past failures, bounds
//    in graphs/policies/fleet-decompose.yaml) · verifyPlan (cycles · too-fine · shared files without an order) · planLanes
//    (dependency waves · overlapping radius inside a wave → one serial lane) · runLane (a sub-cell launched ≤ subcell_attempts,
//    then the parent is blocked with an autopsy). Every effect is a port (src/worker/fleet-decompose-graph.ts).
//
// 세 얼굴: 관측 = the size verdict (every measure ⊕ the bound it hit) · the plan verdict's reasons · one row per sub-cell try ·
//          판단 근거 = fleet-decompose.yaml bounds ⊕ the route decision node's rules ⊕ the outcomes ledger ·
//          수복과 인계 = a rejected plan is planned again with the reasons · exhausted → 대표 decision card · a sub-cell that fails
//          twice blocks the parent with the autopsy (who failed · how often · last words), never a silent partial.
import { contractFromGoal, type GoalContract } from '../kit/goal-contract/index.js';
import { readMemory, suggestReResolveEdges } from '../kit/immune/memory-ledger.js';
import { SIM_WORLD_IDS } from '../ux-sim/sim-world/types.js';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { declaredAtomicInvariant, moduleOf } from '../self-dev/goal-rubric.js';

// ---------- policy (graphs/policies/fleet-decompose.yaml) ----------

export interface FleetDecomposePolicy {
  readonly size: {
    readonly rootPrefixes: readonly string[];
    readonly radiusDepth: number;
    readonly bigAt: { readonly pastFailures: number; readonly namedFiles: number; readonly radiusFiles: number; readonly doneWhenClauses: number; readonly titleScopeItems: number };
    /** A goal listing 1..this many files (goals-file `files:`) is launched as is — never sized big, never split. */
    readonly asIsMaxListedFiles: number;
    readonly titleSeparators: readonly string[];
    readonly doneWhenHeaders: readonly string[];
    readonly openQuestionHeaders: readonly string[];
    readonly wrapperHeaders: readonly string[];
  };
  readonly outcomesLedger: string;
  readonly failureStates: readonly string[];
  readonly plan: { readonly llmRole: string; readonly maxTokens: number; readonly timeoutMs: number; readonly minSubcells: number; readonly maxSubcells: number; readonly maxFilesPerSubcell: number; readonly maxReplans: number };
  readonly scout: { readonly roots: readonly string[]; readonly minWordLen: number; readonly maxFiles: number; readonly stopWords: readonly string[] };
  readonly fanOut: { readonly infraRetries: number; readonly infraRetryHourlyCap: number; readonly infraErrorPatterns: readonly string[]; readonly subcellAttempts: number; readonly maxParallelLanes: number; readonly noSlotWaitSec: number; readonly noSlotMaxWaitMin: number };
  readonly decisionCard: { readonly category: string; readonly dueHours: number };
}

export const FLEET_DECOMPOSE_POLICY_PATH = resolve(import.meta.dir, '../../graphs/policies/fleet-decompose.yaml');
export const GOAL_DECOMPOSE_GRAPH_PATH = resolve(import.meta.dir, '../../graphs/work/goal-decompose.yaml');

const obj = (v: unknown, key: string): Record<string, unknown> => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`fleet-decompose: ${key} must be a mapping`);
  return v as Record<string, unknown>;
};
const int = (v: unknown, key: string, min = 1): number => {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min) throw new Error(`fleet-decompose: ${key} must be an integer ≥ ${min}`);
  return v;
};
const strs = (v: unknown, key: string): string[] => {
  if (!Array.isArray(v) || v.length === 0 || !v.every((s) => typeof s === 'string' && s)) throw new Error(`fleet-decompose: ${key} must be a non-empty list of strings`);
  return v as string[];
};
const str = (v: unknown, key: string): string => {
  if (typeof v !== 'string' || !v.trim()) throw new Error(`fleet-decompose: ${key} must be a string`);
  return v;
};

export function parseFleetDecomposePolicy(text: string): FleetDecomposePolicy {
  const doc = obj(parseYaml(text), 'document');
  if (doc.version !== 1) throw new Error('fleet-decompose: version must be 1');
  const s = obj(doc.size, 'size');
  const b = obj(s.big_at, 'size.big_at');
  const p = obj(doc.plan, 'plan');
  const f = obj(doc.fan_out, 'fan_out');
  const d = obj(doc.decision_card, 'decision_card');
  const sc = obj(doc.scout, 'scout');
  const policy: FleetDecomposePolicy = {
    size: {
      rootPrefixes: strs(s.root_prefixes, 'size.root_prefixes'),
      radiusDepth: int(s.radius_depth, 'size.radius_depth', 0),
      bigAt: {
        pastFailures: int(b.past_failures, 'size.big_at.past_failures'),
        namedFiles: int(b.named_files, 'size.big_at.named_files'),
        radiusFiles: int(b.radius_files, 'size.big_at.radius_files'),
        doneWhenClauses: int(b.done_when_clauses, 'size.big_at.done_when_clauses'),
        titleScopeItems: int(b.title_scope_items, 'size.big_at.title_scope_items'),
      },
      asIsMaxListedFiles: int(s.as_is_max_listed_files, 'size.as_is_max_listed_files', 0),
      titleSeparators: strs(s.title_separators, 'size.title_separators'),
      doneWhenHeaders: strs(s.done_when_headers, 'size.done_when_headers'),
      openQuestionHeaders: strs(s.open_question_headers, 'size.open_question_headers'),
      wrapperHeaders: strs(s.wrapper_headers, 'size.wrapper_headers'),
    },
    outcomesLedger: str(doc.outcomes_ledger, 'outcomes_ledger'),
    failureStates: strs(doc.failure_states, 'failure_states'),
    plan: {
      llmRole: str(p.llm_role, 'plan.llm_role'),
      maxTokens: int(p.max_tokens, 'plan.max_tokens'),
      timeoutMs: int(p.timeout_ms, 'plan.timeout_ms'),
      minSubcells: int(p.min_subcells, 'plan.min_subcells'),
      maxSubcells: int(p.max_subcells, 'plan.max_subcells'),
      maxFilesPerSubcell: int(p.max_files_per_subcell, 'plan.max_files_per_subcell'),
      maxReplans: int(p.max_replans, 'plan.max_replans', 0),
    },
    scout: { roots: strs(sc.roots, 'scout.roots'), minWordLen: int(sc.min_word_len, 'scout.min_word_len'), maxFiles: int(sc.max_files, 'scout.max_files'),
      stopWords: strs(sc.stop_words, 'scout.stop_words') },
    fanOut: { infraRetries: Math.min(int(f.infra_retries, 'fan_out.infra_retries', 0), 5), // 출처: bounded retry safety ceiling
      infraRetryHourlyCap: Math.min(int(f.infra_retry_hourly_cap, 'fan_out.infra_retry_hourly_cap'), 1000), // 출처: inspector safety ceiling
      infraErrorPatterns: strs(f.infra_error_patterns, 'fan_out.infra_error_patterns').map((p) => { new RegExp(p, 'i'); return p; }),
      subcellAttempts: int(f.subcell_attempts, 'fan_out.subcell_attempts'), maxParallelLanes: int(f.max_parallel_lanes, 'fan_out.max_parallel_lanes'),
      noSlotWaitSec: int(f.no_slot_wait_sec, 'fan_out.no_slot_wait_sec'), noSlotMaxWaitMin: int(f.no_slot_max_wait_min, 'fan_out.no_slot_max_wait_min') },
    decisionCard: { category: str(d.category, 'decision_card.category'), dueHours: int(d.due_hours, 'decision_card.due_hours') },
  };
  if (policy.plan.minSubcells > policy.plan.maxSubcells) throw new Error('fleet-decompose: plan.min_subcells > plan.max_subcells');
  return policy;
}

export function loadFleetDecomposePolicy(path = process.env.ELANOUS_FLEET_DECOMPOSE_POLICY ?? FLEET_DECOMPOSE_POLICY_PATH): FleetDecomposePolicy {
  if (!existsSync(path)) throw new Error(`fleet-decompose policy missing: ${path}`);
  return parseFleetDecomposePolicy(readFileSync(path, 'utf8'));
}

export const expandHomePath = (p: string): string => (p === '~' ? homedir() : p.startsWith('~/') ? join(homedir(), p.slice(2)) : p);

// ---------- the cell text ----------

export interface ParsedCell {
  /** One invariant that requires all named modules to change together. */
  readonly atomicInvariant?: string;
  readonly title: string;
  /** Repo paths the text names (deduplicated · in order). */
  readonly namedFiles: readonly string[];
  /** The cell's own done-when line (null = none found). */
  readonly doneWhen: string | null;
  readonly doneWhenClauses: number;
  readonly openQuestions: readonly string[];
  readonly titleScopeItems: number;
}

const PATH_TOKEN = /(?:^|[\s`'"(\[])((?:src|scripts|graphs|apps|docs|test|packages)\/[\w@.\-/]+\.[a-z]{1,5})(?=$|[\s`'",)\]:;]|\.(?:\s|$))/gm;
const startsWithHeader = (line: string, headers: readonly string[]): string | null => {
  const l = line.replace(/^[\s>*#-]+/, '');
  for (const h of headers) if (l.toLowerCase().startsWith(h.toLowerCase())) return l.slice(h.length).replace(/^\s*(?:\([^)]*\))?\s*[:：]?\s*/, '');
  return null;
};

/** Clauses of one done-when line: «(a) … (b) …» markers, else «;» / « · » separated parts. */
export function countDoneWhenClauses(text: string): number {
  const t = text.trim();
  if (!t) return 0;
  const markers = t.match(/(?:^|\s)\([a-z]\)\s/g);
  if (markers && markers.length >= 2) return markers.length;
  return t.split(/\s*;\s*|\s+·\s+/).filter((x) => x.trim()).length;
}

/** The cell part of a goal: everything above the launcher's wrapper (size.wrapper_headers). */
export function cellPart(text: string, policy: Pick<FleetDecomposePolicy, 'size'>): string {
  const lines = text.split('\n');
  const at = lines.findIndex((l) => policy.size.wrapperHeaders.some((h) => l.trim().startsWith(h)));
  return (at < 0 ? lines : lines.slice(0, at)).join('\n');
}

export function parseCellText(goalText: string, policy: FleetDecomposePolicy): ParsedCell {
  const text = cellPart(goalText, policy);
  const lines = text.split('\n');
  const title = (lines.find((l) => l.trim()) ?? '').trim();
  const named: string[] = [];
  for (const m of text.matchAll(PATH_TOKEN)) { const p = m[1]!.replace(/[.]+$/, ''); if (!named.includes(p)) named.push(p); }
  let doneWhen: string | null = null;
  const openQuestions: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (doneWhen === null) {
      const dw = startsWithHeader(line, policy.size.doneWhenHeaders);
      if (dw !== null && dw.trim()) doneWhen = dw.trim();
    }
    const oq = startsWithHeader(line, policy.size.openQuestionHeaders);
    if (oq !== null) {
      if (oq.trim() && !/^(?:none|없음|-)$/i.test(oq.trim())) openQuestions.push(oq.trim());
      for (let j = i + 1; j < lines.length; j++) {
        const next = lines[j]!;
        if (!next.trim()) break;
        const bullet = /^\s*(?:[-*•]|\d+[.)])\s+(.+)$/.exec(next);
        if (!bullet) break;
        openQuestions.push(bullet[1]!.trim());
      }
    }
  }
  const head = title.replace(/\([^)]*\)/g, ' ').replace(/`[^`]*`/g, ' ');
  const afterId = head.includes(' — ') ? head.split(' — ').slice(1).join(' — ') : head;
  const sep = new RegExp(policy.size.titleSeparators.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'));
  const titleScopeItems = Math.max(0, ...afterId.split(' — ').map((seg) => seg.split(sep).filter((x) => x.trim()).length));
  const doneWhenClauses = doneWhen ? countDoneWhenClauses(doneWhen) : 0;
  const atomicInvariant = doneWhenClauses === 1 ? declaredAtomicInvariant(text) : undefined;
  return { title, namedFiles: named, doneWhen, doneWhenClauses, openQuestions, titleScopeItems, ...(atomicInvariant ? { atomicInvariant } : {}) };
}

// ---------- size ----------

export interface DecomposeGoal {
  readonly id: string;
  readonly goal: string;
  readonly contract?: unknown;
  readonly cellId?: string;
  /** Set on a sub-cell — never sized or split again. */
  readonly parent?: string;
  readonly files?: readonly string[];
  /** FLEET-DECOMPOSE-FLEET-FAILURES: the failures the caller counted across the whole fleet (the conductor's attempts) — the host's
   *  own outcomes ledger only sees the runs on this host, so a cell retried host to host never reached big_at.past_failures. */
  readonly pastFailures?: number;
}

export type SizeClass = 'small' | 'big';

export interface SizeVerdict {
  readonly kind: 'cell' | 'subcell';
  readonly size_class: SizeClass;
  readonly open_questions: number;
  readonly past_failures: number;
  readonly named_files: number;
  readonly radius_files: number;
  readonly done_when_clauses: number;
  readonly title_scope_items: number;
  /** Files the goal lists itself (goals-file `files:` · existing or new). */
  readonly listed_files: number;
  /** Author-declared invariant accepted as one CORE across modules. */
  readonly atomic_invariant?: string;
  /** Short explicit file list with no independent acceptance clauses at the big bound. */
  readonly as_is: boolean;
  /** Each bound reached, e.g. «past_failures 4 ≥ 2». Retained for atomic CORE decisions. */
  readonly reasons: readonly string[];
  readonly files: readonly string[];
  readonly questions: readonly string[];
  readonly memory_suggestions?: readonly string[];
}

export function sizeGoal(input: {
  readonly goal: DecomposeGoal;
  readonly parsed: ParsedCell;
  /** Named files that exist in the repo (the caller filters). */
  readonly files: readonly string[];
  readonly radiusFiles: number;
  readonly pastFailures: number;
}, policy: FleetDecomposePolicy): SizeVerdict {
  const b = policy.size.bigAt;
  const m = {
    past_failures: input.pastFailures,
    named_files: input.files.length,
    radius_files: input.radiusFiles,
    done_when_clauses: input.parsed.doneWhenClauses,
    title_scope_items: input.parsed.titleScopeItems,
  };
  const bound: Record<keyof typeof m, number> = { past_failures: b.pastFailures, named_files: b.namedFiles, radius_files: b.radiusFiles,
    done_when_clauses: b.doneWhenClauses, title_scope_items: b.titleScopeItems };
  const isSub = !!input.goal.parent?.trim();
  const listed = new Set(input.goal.files ?? []).size;
  // A short file list is scoped for one capsule unless the acceptance clauses reach the split bound.
  const modules = new Set([...input.parsed.namedFiles, ...(input.goal.files ?? [])].map(moduleOf));
  const atomicInvariant = !isSub && modules.size > 1 ? input.parsed.atomicInvariant : undefined;
  const asIs = !isSub && !atomicInvariant && listed > 0 && listed <= policy.size.asIsMaxListedFiles
    && m.done_when_clauses < b.doneWhenClauses;
  const reasons = isSub || asIs ? [] : (Object.keys(m) as (keyof typeof m)[]).filter((k) => m[k] >= bound[k]).map((k) => `${k} ${m[k]} ≥ ${bound[k]}`);
  const paths = [...input.files, ...input.parsed.namedFiles, ...(input.goal.files ?? [])];
  const memorySuggestions = paths.length ? suggestReResolveEdges(paths, readMemory()) : [];
  return { kind: isSub ? 'subcell' : 'cell', size_class: reasons.length > 0 && !atomicInvariant ? 'big' : 'small', open_questions: isSub ? 0 : input.parsed.openQuestions.length,
    ...m, listed_files: listed, as_is: asIs, ...(atomicInvariant ? { atomic_invariant: atomicInvariant } : {}), reasons, files: input.files, questions: isSub ? [] : input.parsed.openQuestions,
    ...(memorySuggestions.length ? { memory_suggestions: memorySuggestions } : {}) };
}

// ---------- outcomes ledger (past failures) ----------

export interface GoalOutcomeRow { readonly cell: string; readonly state: string; readonly summary: string; readonly at: string; readonly pr?: number | null; readonly parent?: string }

/** The PR named by the graph engine's own end line (src/worker/child-harness-graph.ts graphEndLine — the batch envelope summary
 *  since the capsule runs runGraph): `graph pr-opened · engine graph · run … · pr https://…/pull/<n>[ · detail]` → n. Only an
 *  engine-written line counts — the first segment must be `graph pr-opened|merged` and the second `engine …`; the first
 *  `pr <url>` segment wins (a detail echo after it never does). FLEET-DECOMPOSE-GRAPH-PR (12-07 night batch A: 6 sub-cell
 *  tries opened PRs — one merged — yet each was counted failed, retried into a duplicate PR, and blocked its parent). */
export function graphEndPr(summary: string): number | null {
  const line = summary.split('\n').map((l) => l.trim()).find((l) => /^graph \S+ · engine /.test(l)) ?? '';
  const seg = line.split(' · ');
  if (!/^graph (?:pr-opened|merged)$/.test(seg[0] ?? '') || !/^engine \S+$/.test(seg[1] ?? '')) return null;
  const pr = seg.slice(2).map((s) => /^pr https?:\/\/\S+\/pull\/(\d+)$/.exec(s)).find((m) => m !== null);
  const n = pr ? Number(pr[1]) : 0;
  return n > 0 ? n : null;
}

/** The child's required LAST line `CHILD_RESULT <ID> pr=<n> …` → n, or the graph engine's end line (graphEndPr). null = no PR:
 *  the last non-empty line is not a CHILD_RESULT line · it names another cell than `cellId` (when given) · pr is 0 / none.
 *  A CHILD_RESULT quoted mid-text never counts (false-OK — the LIVE-OUTCOME-DONE-WHEN class). The engine line carries no cell
 *  id: it is the envelope of the one goal the caller launched, written by the runner, not by the model. */
export function childResultPr(summary: string, cellId?: string): number | null {
  const graph = graphEndPr(summary);
  if (graph !== null) return graph;
  const last = (summary.split('\n').map((l) => l.trim()).filter(Boolean).at(-1) ?? '').replace(/^`+|`+$/g, '');
  const m = /^CHILD_RESULT\s+(\S+)\s+pr=#?(\d+)\b/.exec(last);
  if (!m) return null;
  if (cellId !== undefined && m[1]!.replace(/#\d+$/, '').toUpperCase() !== cellId.trim().toUpperCase()) return null;
  const n = Number(m[2]);
  return n > 0 ? n : null;
}

/** One sub-cell try's verdict from its batch envelope: done ⊕ a PR (CHILD_RESULT or the graph engine's end line) = ok. */
export function subCellVerdict(state: string | undefined, summary: string, subId: string): { ok: boolean; pr: number | null } {
  const pr = childResultPr(summary, subId);
  return { ok: state === 'done' && pr !== null, pr };
}

/** The ledger state of one finished envelope: a «done» child that named no PR ended interim (nothing to land). */
export function outcomeState(state: string, summary: string, cellId?: string): string {
  return state === 'done' && childResultPr(summary, cellId) === null ? 'interim' : state;
}

export function countPastFailures(rows: readonly GoalOutcomeRow[], cellId: string, policy: Pick<FleetDecomposePolicy, 'failureStates'>): number {
  const id = cellId.trim().toUpperCase();
  return rows.filter((r) => r.cell.trim().toUpperCase() === id && policy.failureStates.includes(r.state)).length;
}

export function parseOutcomeRows(text: string): GoalOutcomeRow[] {
  return text.split('\n').flatMap((line) => {
    if (!line.trim()) return [];
    try {
      const r = JSON.parse(line) as Record<string, unknown>;
      return typeof r.cell === 'string' && typeof r.state === 'string'
        ? [{ cell: r.cell, state: r.state, summary: typeof r.summary === 'string' ? r.summary : '', at: typeof r.at === 'string' ? r.at : '',
          ...(typeof r.pr === 'number' ? { pr: r.pr } : {}), ...(typeof r.parent === 'string' ? { parent: r.parent } : {}) }]
        : [];
    } catch { return []; }
  });
}

// ---------- scout (repo grounding for the brain) ----------

/** Words of the cell text worth matching against paths (lowercase · ASCII · plural «s» dropped · stop words out). */
export function cellWords(text: string, policy: Pick<FleetDecomposePolicy, 'scout'>): string[] {
  const stop = new Set(policy.scout.stopWords.map((w) => w.toLowerCase()));
  const words = new Set<string>();
  for (const m of text.toLowerCase().matchAll(/[a-z][a-z0-9]+/g)) {
    for (const part of m[0].split(/(?<=[a-z])(?=[0-9])/)) {
      const w = part.length > policy.scout.minWordLen && part.endsWith('s') ? part.slice(0, -1) : part;
      if (w.length >= policy.scout.minWordLen && !stop.has(w) && !stop.has(part)) words.add(w);
    }
  }
  return [...words];
}

/** Repo files whose path shares the most words with the cell (ties: shorter path) — the brain's file menu. */
export function scoutCandidates(cellText: string, files: readonly string[], policy: Pick<FleetDecomposePolicy, 'scout'>): string[] {
  const words = cellWords(cellText, policy);
  if (words.length === 0) return [];
  const scored = files.flatMap((f) => {
    const segs = f.toLowerCase().split(/[/._-]+/);
    const hits = words.filter((w) => segs.some((s) => s === w || s.startsWith(w))).length;
    return hits > 0 ? [{ f, hits }] : [];
  });
  return scored.sort((a, b) => b.hits - a.hits || a.f.length - b.f.length || a.f.localeCompare(b.f)).slice(0, policy.scout.maxFiles).map((x) => x.f);
}

// ---------- the plan ----------

export interface SubCell {
  readonly id: string;
  readonly title: string;
  readonly files: readonly string[];
  readonly doneWhen: string;
  readonly dependsOn: readonly string[];
  /** One SimKit line: `eln sim new <world>/<SCENE-ID> --cell <id> --title "…"`. */
  readonly sim: string;
  readonly coreId?: string;
  readonly edgeIds?: readonly string[];
}

export interface DecomposePlan { readonly subcells: readonly SubCell[] }

const asStrings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim()) : []);

/** The LLM answer → a plan. Accepts a bare JSON object or one fenced block; snake_case or camelCase keys. */
export function parsePlanText(text: string): DecomposePlan | { error: string } {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  const body = (fenced ? fenced[1]! : text).trim();
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start < 0 || end <= start) return { error: 'plan: no JSON object in the answer' };
  let raw: unknown;
  try { raw = JSON.parse(body.slice(start, end + 1)); } catch (e) { return { error: `plan: invalid JSON (${e instanceof Error ? e.message : String(e)})` }; }
  const list = (raw as { subcells?: unknown; sub_cells?: unknown }).subcells ?? (raw as { sub_cells?: unknown }).sub_cells;
  if (!Array.isArray(list)) return { error: 'plan: «subcells» list missing' };
  const subcells = list.map((x): SubCell => {
    const o = (x ?? {}) as Record<string, unknown>;
    return {
      id: typeof o.id === 'string' ? o.id.trim() : '',
      title: typeof o.title === 'string' ? o.title.trim() : '',
      files: asStrings(o.files),
      doneWhen: typeof o.done_when === 'string' ? o.done_when.trim() : typeof o.doneWhen === 'string' ? o.doneWhen.trim() : '',
      dependsOn: asStrings(o.depends_on ?? o.dependsOn),
      ...(typeof o.core_id === 'string' ? { coreId: o.core_id } : {}),
      ...(Array.isArray(o.edge_ids) ? { edgeIds: asStrings(o.edge_ids) } : {}),
      sim: typeof o.sim === 'string' ? o.sim.trim() : '',
    };
  });
  return { subcells };
}

/** Topological order (Kahn · ties keep plan order) · null = a cycle. */
export function topoOrder(subs: readonly SubCell[]): string[] | null {
  const ids = subs.map((s) => s.id);
  const indeg = new Map(ids.map((id) => [id, 0]));
  for (const s of subs) for (const d of s.dependsOn) if (indeg.has(d)) indeg.set(s.id, (indeg.get(s.id) ?? 0) + 1);
  const out: string[] = [];
  const ready = ids.filter((id) => indeg.get(id) === 0);
  while (ready.length) {
    ready.sort((a, b) => ids.indexOf(a) - ids.indexOf(b));
    const id = ready.shift()!;
    out.push(id);
    for (const s of subs) {
      if (!s.dependsOn.includes(id)) continue;
      const n = (indeg.get(s.id) ?? 0) - 1;
      indeg.set(s.id, n);
      if (n === 0) ready.push(s.id);
    }
  }
  return out.length === ids.length ? out : null;
}

/** a reaches b through depends_on (b depends on … a). */
function ordered(subs: readonly SubCell[], a: string, b: string): boolean {
  const by = new Map(subs.map((s) => [s.id, s]));
  const seen = new Set<string>();
  const stack = [b];
  while (stack.length) {
    const cur = stack.pop()!;
    for (const d of by.get(cur)?.dependsOn ?? []) {
      if (d === a) return true;
      if (!seen.has(d)) { seen.add(d); stack.push(d); }
    }
  }
  return false;
}

/** A sub-cell's slice of the parent contract. When the parent has edges the sub-cell must name its edge_ids explicitly — an omitted
 *  list is not «no edge applies» (#43790 review) and a code sub-cell carries at least one parent edge (#43818 review r3). */
export function subcellContract(parent: GoalContract, sub: SubCell): GoalContract | undefined {
  const core = parent.core.find(row => row.id === sub.coreId);
  // every code sub-cell carries ≥1 parent edge when the parent has edges (the code-cell door refuses an edge-less contract)
  if (parent.edges.length && !sub.edgeIds?.length) return undefined;
  const edgeIds = sub.edgeIds ?? [];
  const edges = parent.edges.filter(row => edgeIds.includes(row.id));
  if (!core || edges.length !== edgeIds.length) return undefined;
  return { ...parent, core: [core], edges, ...(!edges.length ? { edges_none_reason: 'The parent contract has no edge rows' } : {}) };
}

/** A sub-cell of a parent with no goal-contract@1 (a legacy cell): the contract is its own done-when ⊕ the planned scene its sim line
 *  names (status new — written by the sub-cell). Every sub-cell is a code cell, and the cell and launch doors require a complete
 *  contract, so a legacy parent's split keeps working instead of failing at register (#43818 review). undefined = no usable sim line. */
export function legacySubcellContract(sub: SubCell): GoalContract | undefined {
  const m = /^eln sim new ([\w-]+)\/([A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*)\b/.exec(sub.sim);
  const device = SIM_WORLD_IDS.find((id) => id === m?.[1]);
  if (!m || !device || !sub.doneWhen) return undefined;
  const scene = { kind: 'sim' as const, ref: `${device}/${m[2]}`, status: 'new' as const };
  return {
    contract: 'goal-contract@1',
    core: [{ id: 'C1', claim: sub.doneWhen, security4: 'none', proof: scene }],
    sim: { device, status: 'exists' },
    edges: [{ id: 'E1', case: `${sub.title}: the input boundary the sub-cell scene pins`, expect: 'pinned', proof: scene }],
    universe: [{ id: 'U1', universe: 'test', event: `Run ${scene.ref} at the sub-cell entry point`, proof: scene }],
  };
}

/** The sub-cell contract to register and launch: the parent's slice when the parent has a contract, the legacy promotion when it has none. */
export function subcellContractFor(parent: { goal: string; contract?: unknown }, sub: SubCell): GoalContract | undefined {
  const source = contractFromGoal(parent);
  if ('value' in source) return subcellContract(source.value, sub);
  return 'missing' in source && source.missing ? legacySubcellContract(sub) : undefined;
}

export interface PlanVerdict { readonly ok: boolean; readonly reasons: readonly string[]; readonly order: readonly string[] }

/** Reject: bad ids · too few / too many sub-cells · a sub-cell with no file or more than max files · more than one done-when ·
 *  no sim line · unknown depends_on · a cycle · two sub-cells writing one file with no order between them · identical file sets. */
export function verifyPlan(plan: DecomposePlan, policy: FleetDecomposePolicy,
  pathState: (path: string) => 'file' | 'dir' | 'missing' = () => 'file', declared: readonly string[] = [], contract?: GoalContract): PlanVerdict {
  // FLEET-BATCH-NO-REFUSE: the goal's own listed files (and their directories) may be new — never «does not exist»
  const dirOf = (f: string): string => (f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : '.');
  const declaredDirs = new Set(declared.map(dirOf));
  const p = policy.plan;
  const subs = plan.subcells;
  const reasons: string[] = [];
  const ids = subs.map((s) => s.id);
  if (subs.length < p.minSubcells) reasons.push(`too few sub-cells: ${subs.length} < ${p.minSubcells} (a split into one is no split)`);
  if (subs.length > p.maxSubcells) reasons.push(`too fine: ${subs.length} sub-cells > ${p.maxSubcells}`);
  if (ids.some((id) => !/^[A-Z0-9][A-Z0-9-]*$/.test(id))) reasons.push(`sub-cell ids must be UPPER-KEBAB: ${ids.filter((id) => !/^[A-Z0-9][A-Z0-9-]*$/.test(id)).join(', ') || '(empty)'}`);
  if (new Set(ids).size !== ids.length) reasons.push('duplicate sub-cell ids');
  for (const s of subs) {
    if (s.files.length === 0) reasons.push(`${s.id}: too fine — names no file`);
    if (s.files.length > p.maxFilesPerSubcell) reasons.push(`${s.id}: ${s.files.length} files > ${p.maxFilesPerSubcell}`);
    for (const f of s.files) {
      if (pathState(f) !== 'missing') continue;
      const dir = dirOf(f);
      if (declared.includes(f) || declaredDirs.has(dir)) continue;
      if (pathState(dir) !== 'dir') reasons.push(`${s.id}: ${f} does not exist and neither does ${dir}/ — pick files from the candidate list`);
    }
    if (!s.doneWhen) reasons.push(`${s.id}: no done-when`);
    else if (countDoneWhenClauses(s.doneWhen) > 1) reasons.push(`${s.id}: more than one done-when clause`);
    if (contract && !subcellContract(contract, s)) reasons.push(`${s.id}: choose one parent core_id and at least one parent edge_id it carries`);
    if (!s.sim.startsWith('eln sim new ')) reasons.push(`${s.id}: no sim line («eln sim new <world>/<SCENE-ID> …»)`);
    for (const d of s.dependsOn) if (!ids.includes(d)) reasons.push(`${s.id}: depends_on unknown ${d}`);
    if (s.dependsOn.includes(s.id)) reasons.push(`${s.id}: depends on itself`);
  }
  if (contract) {
    for (const row of contract.core) if (!subs.some(s => s.coreId === row.id)) reasons.push(`No sub-cell covers core ${row.id}`);
    for (const row of contract.edges) if (!subs.some(s => s.edgeIds?.includes(row.id))) reasons.push(`No sub-cell covers edge ${row.id}`);
  }
  const order = topoOrder(subs.map((s) => ({ ...s, dependsOn: s.dependsOn.filter((d) => ids.includes(d)) })));
  if (!order) reasons.push(`cycle in depends_on: ${cycleOf(subs).join(' → ')}`);
  for (let i = 0; i < subs.length; i++) {
    for (let j = i + 1; j < subs.length; j++) {
      const a = subs[i]!; const b = subs[j]!;
      const shared = a.files.filter((f) => b.files.includes(f));
      if (shared.length === 0) continue;
      if (shared.length === a.files.length && shared.length === b.files.length) reasons.push(`${a.id} and ${b.id}: same files (${shared.join(', ')}) — one sub-cell`);
      else if (order && !ordered(subs, a.id, b.id) && !ordered(subs, b.id, a.id)) reasons.push(`${a.id} and ${b.id} both write ${shared.join(', ')} with no order (add depends_on)`);
    }
  }
  return { ok: reasons.length === 0, reasons, order: order ?? [] };
}

function cycleOf(subs: readonly SubCell[]): string[] {
  const by = new Map(subs.map((s) => [s.id, s]));
  const state = new Map<string, 1 | 2>();
  const path: string[] = [];
  const dfs = (id: string): string[] | null => {
    state.set(id, 1); path.push(id);
    for (const d of by.get(id)?.dependsOn ?? []) {
      if (!by.has(d)) continue;
      if (state.get(d) === 1) return [...path.slice(path.indexOf(d)), d];
      if (!state.has(d)) { const c = dfs(d); if (c) return c; }
    }
    state.set(id, 2); path.pop();
    return null;
  };
  for (const s of subs) if (!state.has(s.id)) { const c = dfs(s.id); if (c) return c; }
  return [];
}

// ---------- waves ⊕ lanes ----------

/** One lane = sub-cells of one wave whose radius overlaps — run one after another. `wave` = dependency depth. */
export interface DecomposeLane { readonly lane: string; readonly wave: number; readonly serial: boolean; readonly subcells: readonly string[] }

/** Dependency waves (wave = 1 + the deepest depends_on) · inside a wave, overlapping radius → one serial lane (union-find) ·
 *  lanes of one wave run at once (one map-reduce@1 call per wave) · a wave starts when the one before it ended. */
export function planLanes(plan: DecomposePlan, order: readonly string[], radiusOf: (files: readonly string[]) => readonly string[]): DecomposeLane[] {
  const subs = plan.subcells;
  const by = new Map(subs.map((s) => [s.id, s]));
  const wave = new Map<string, number>();
  for (const id of order) wave.set(id, Math.max(-1, ...(by.get(id)?.dependsOn ?? []).map((d) => wave.get(d) ?? -1)) + 1);
  const radii = new Map(subs.map((s) => [s.id, new Set([...s.files, ...radiusOf(s.files)])]));
  const lanes: DecomposeLane[] = [];
  const waves = Math.max(-1, ...wave.values()) + 1;
  for (let w = 0; w < waves; w++) {
    const ids = order.filter((id) => wave.get(id) === w);
    const parent = ids.map((_, i) => i);
    const find = (i: number): number => { while (parent[i] !== i) { parent[i] = parent[parent[i]!]!; i = parent[i]!; } return i; };
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
      const a = radii.get(ids[i]!)!; const b = radii.get(ids[j]!)!;
      if ([...a].some((f) => b.has(f))) { const x = find(i); const y = find(j); if (x !== y) parent[Math.max(x, y)] = Math.min(x, y); }
    }
    const groups = new Map<number, string[]>();
    ids.forEach((id, i) => { const r = find(i); groups.set(r, [...(groups.get(r) ?? []), id]); });
    for (const members of [...groups.entries()].sort(([a], [b]) => a - b).map(([, m]) => m)) {
      lanes.push({ lane: `w${w}:${members[0]}`, wave: w, serial: members.length > 1, subcells: members });
    }
  }
  return lanes;
}

// ---------- sub-cell goals ----------

const lower = (id: string): string => id.toLowerCase();

/** The goal text a child gets for one sub-cell: the sub-cell, its base (main ⊕ each dependency's branch) and the parent's rules. */
export function subcellGoalText(parent: DecomposeGoal, sub: SubCell, plan: DecomposePlan): string {
  const lines = parent.goal.split('\n');
  const parentTitle = (lines.find((l) => l.trim()) ?? parent.id).trim();
  const rulesAt = lines.findIndex((l) => /^Rules\b/.test(l.trim()));
  const rules = rulesAt >= 0 ? lines.slice(rulesAt).join('\n').replaceAll(parent.cellId ?? parent.id, sub.id) : '';
  const branch = `fleet/${lower(sub.id)}`;
  const deps = sub.dependsOn.map((d) => `origin/fleet/${lower(d)}`);
  const n = plan.subcells.findIndex((s) => s.id === sub.id) + 1;
  return [
    `${sub.id} — ${sub.title} (sub-cell ${n}/${plan.subcells.length} of ${parent.cellId ?? parent.id})`,
    '',
    `Parent (context only — do ONLY this sub-cell): ${parentTitle}`,
    `Files: ${sub.files.join(', ')}`,
    `Done-when (cell): ${sub.doneWhen}`,
    `Sim scene: \`${sub.sim}\` — scaffold it, fill run() with literal expectations, run it, flip its expect row to green.`,
    ...(sub.dependsOn.length ? [`Depends on: ${sub.dependsOn.join(', ')} — their branches are your base.`] : []),
    '',
    'Steps:',
    `1. \`git fetch origin main${deps.map((d) => ` ${d.replace('origin/', '')}`).join('')} && git checkout -B ${branch} origin/main${deps.map((d) => ` && git merge --no-edit ${d}`).join('')}\`.`,
    `2. Change only the files above (one more test/sim file next to them is fine). Focused tests + the sim scene green.`,
    `3. Commit \`<type>(<area>): <what> (${sub.id})\` + S/C/Q/A body + trailer \`Co-authored-by: fleet-batch <fleet-batch@elanous.local>\` · \`git push -u origin ${branch}\`.`,
    `4. \`gh pr create --draft --base main --head ${branch} --label elanous:keep\` · body: parent ${parent.cellId ?? parent.id} · depends on ${sub.dependsOn.join(', ') || 'none'} · done-when · raw test lines · \`지도 갱신 메모: none\`.`,
    '',
    ...(rules ? [rules] : [`Last line of your final reply, exactly: \`CHILD_RESULT ${sub.id} pr=<number> head=<12-char sha> tests=<pass>/<fail> <one-line reason>\``]),
  ].join('\n');
}

// ---------- a lane run ----------

export interface SubCellTry { readonly subcell: string; readonly attempt: number; readonly ok: boolean; readonly pr: number | null; readonly summary: string }

export interface LaneResult {
  readonly lane: string;
  readonly ok: boolean;
  readonly tries: readonly SubCellTry[];
  /** pr per finished sub-cell. */
  readonly prs: Readonly<Record<string, number | null>>;
  /** Set when a sub-cell failed every attempt — the parent's autopsy line. */
  readonly autopsy: string | null;
  /** Sub-cells never started (after the failed one). */
  readonly skipped: readonly string[];
}

/** Attempts and finished sub-cells across lane runs (a map-reduce retry of a lane resumes — never redoes a finished sub-cell and
 *  never gives a sub-cell more than `attempts` launches in total). */
export interface LaneMemo { readonly tries: Map<string, SubCellTry[]>; readonly prs: Map<string, number | null> }
export const newLaneMemo = (): LaneMemo => ({ tries: new Map(), prs: new Map() });

/** One lane: sub-cells in order · each launched ≤ attempts (in total) · the first sub-cell that fails every attempt stops the lane. */
export async function runLane(lane: DecomposeLane, subs: ReadonlyMap<string, SubCell>, attempts: number,
  runSubCell: (sub: SubCell, attempt: number) => Promise<{ ok: boolean; pr: number | null; summary: string }>,
  opts: { readonly signal?: AbortSignal; readonly memo?: LaneMemo; readonly infraRetries?: number; readonly infraPatterns?: readonly string[]; readonly onInfraRetry?: (sub: string, cause: string) => void } = {}): Promise<LaneResult> {
  const memo = opts.memo ?? newLaneMemo();
  const all = (): SubCellTry[] => lane.subcells.flatMap((id) => memo.tries.get(id) ?? []);
  const prsOf = (): Record<string, number | null> => Object.fromEntries(lane.subcells.filter((id) => memo.prs.has(id)).map((id) => [id, memo.prs.get(id)!]));
  for (let i = 0; i < lane.subcells.length; i++) {
    const id = lane.subcells[i]!;
    if (memo.prs.has(id)) continue;
    const sub = subs.get(id)!;
    const mine = memo.tries.get(id) ?? [];
    memo.tries.set(id, mine);
    while (!memo.prs.has(id)) {
      const infra = (summary: string): boolean => /(?:^|[ ·])graph error(?:[ ·]|$)/i.test(summary) && (opts.infraPatterns ?? []).some((p) => new RegExp(p, 'i').test(summary.split('failed node ').at(-1) ?? ''));
      const infraCount = mine.filter((t) => infra(t.summary)).length;
      const goalCount = mine.length - infraCount;
      const lastInfra = mine.length > 0 && infra(mine.at(-1)!.summary);
      if (lastInfra ? infraCount > (opts.infraRetries ?? 0) : goalCount >= attempts) break;
      if (lastInfra) opts.onInfraRetry?.(id, mine.at(-1)!.summary);
      if (opts.signal?.aborted) return { lane: lane.lane, ok: false, tries: all(), prs: prsOf(), autopsy: `cancelled before ${id}`, skipped: lane.subcells.slice(i) };
      const a = mine.length + 1;
      let r: { ok: boolean; pr: number | null; summary: string };
      try { r = await runSubCell(sub, a); } catch (e) { r = { ok: false, pr: null, summary: `launch threw: ${e instanceof Error ? e.message : String(e)}` }; }
      mine.push({ subcell: id, attempt: a, ok: r.ok, pr: r.pr, summary: r.summary.split('\n').filter((l) => l.trim()).at(-1)?.slice(0, 1000) ?? '' });
      if (r.ok) memo.prs.set(id, r.pr);
    }
    if (!memo.prs.has(id)) {
      const autopsy = `${id} failed ${mine.length}/${attempts} tries — ${mine.map((t) => `#${t.attempt}: ${t.summary || '(no output)'}`).join(' · ')}`;
      return { lane: lane.lane, ok: false, tries: all(), prs: prsOf(), autopsy, skipped: lane.subcells.slice(i + 1) };
    }
  }
  return { lane: lane.lane, ok: true, tries: all(), prs: prsOf(), autopsy: null, skipped: [] };
}

// ---------- the decompose prompt ----------

export function decomposePrompt(goal: DecomposeGoal, size: SizeVerdict, policy: FleetDecomposePolicy, rejected: readonly string[] = [],
  candidates: readonly string[] = []): { system: string; user: string } {
  const p = policy.plan;
  const system = [
    'You split one software work cell into sub-cells that a coding agent finishes in one session each.',
    `Rules: ${p.minSubcells}–${p.maxSubcells} sub-cells · each touches 1–${p.maxFilesPerSubcell} repo files (repo-relative paths that EXIST, or a new file in an existing directory) · each has ONE done-when (one observable check, no «;» lists) ·`,
    'explicit depends_on (ids of earlier sub-cells it needs; no cycles) · two sub-cells that write the same file MUST be ordered by depends_on ·',
    'each has one SimKit line `eln sim new <world>/<SCENE-ID> --cell <SUB-ID> --title "<what the scene proves>"` ·',
    `ids = <PARENT-ID>-<N> upper-kebab. Answer ONLY a JSON object: {"subcells":[{"id","title","files":[],"done_when","depends_on":[],"sim"}]}.`,
  ].join('\n');
  const contract = contractFromGoal(goal);
  const user = [
    ...('value' in contract ? ['Name one parent core_id and the parent edge_ids it carries on each subcell (at least one when the parent has edges).', JSON.stringify(contract.value)] : []),
    `Parent cell id: ${goal.cellId ?? goal.id}`,
    `Size: ${size.reasons.join(' · ') || 'small'} · files named: ${size.files.join(', ') || 'none'}`,
    ...(size.memory_suggestions?.map(s => `Learned edge: ${s}`) ?? []),
    ...(candidates.length ? ['Repo files that match the cell (pick sub-cell files from these, or a NEW file inside one of their directories):', ...candidates.map((f) => `- ${f}`)] : []),
    ...(rejected.length ? ['The previous plan was rejected — fix every point:', ...rejected.map((r) => `- ${r}`)] : []),
    '',
    'Cell text:',
    cellPart(goal.goal, policy),
  ].join('\n');
  return { system, user };
}
