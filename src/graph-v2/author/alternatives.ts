// CANVAS-ALTERNATIVES (0.4.12 P1 · 내부 문서 `WORKFLOW-CANVAS` §7 «대안 비교» · §8-2 «대안 기본 2안»).
//
// S: the chat author (authorGraph · CANVAS-CHAT-AUTHOR) returns one draft with its five checks.
// C: comparing two shapes meant asking twice and losing the first; storing every draft fills the version store with
//    drafts nobody chose.
// Q: how does the canvas show N drafts side by side and keep only the one picked?
// A: authorAlternatives() runs the SAME author door N times (graphs/policies/canvas-alternatives.yaml · default 2), each
//    asked for a distinct approach; every card carries node count · estimated cost (upper bounds from the draft) · the
//    five check rows; a card that fails a check (e.g. the scope lock) is disabled with its reason. pickAlternative()
//    applies only the picked draft through the CANVAS-EDIT-DIFF engine (applyCanvasEdit · one ledger row whose why ends
//    «N안 중 k»); the others are never written anywhere.
//
// 세 얼굴: 관측 = `canvas.author.alternatives` debug line (count · enabled labels) ⊕ the apply ledger row «N안 중 k» /
//          판단 근거 = each draft's five checks (authorGraph) ⊕ the policy numbers / 수복과 인계 = a disabled card says why;
//          a stale base or a failed apply returns the engine's error (nothing half-applied).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { debug } from '../../debug/log.js';
import type { GraphWizardDeps } from '../../graph-wizard/generate.js';
import { applyCanvasEdit, graphV2VersionHash, type ApplyHistoryOptions, type CanvasApplyResult } from './apply-history.js';
import { authorGraph, type AuthorInput, type AuthorResult } from './author.js';

const POLICY_PATH = join(import.meta.dir, '..', '..', '..', 'graphs', 'policies', 'canvas-alternatives.yaml');
const LABELS = 'ABCDEFGHIJ';

export interface AlternativesPolicy { readonly defaultCount: number; readonly maxCount: number; readonly brainTypes: readonly string[] }

export function loadAlternativesPolicy(path = POLICY_PATH): AlternativesPolicy {
  const doc = parse(readFileSync(path, 'utf8')) as Record<string, unknown> | null;
  const int = (key: string): number => {
    const v = doc?.[key];
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > LABELS.length) throw new Error(`canvas-alternatives.yaml: ${key} must be an integer in 1..${LABELS.length}`);
    return v;
  };
  const brain = doc?.brain_types;
  if (!Array.isArray(brain) || brain.some((t) => typeof t !== 'string')) throw new Error('canvas-alternatives.yaml: brain_types must be a list of node types');
  const policy = { defaultCount: int('default_count'), maxCount: int('max_count'), brainTypes: brain as string[] };
  if (policy.defaultCount > policy.maxCount) throw new Error('canvas-alternatives.yaml: default_count above max_count');
  return policy;
}

export interface CostEstimate {
  /** Upper bound of node visits (Σ max_visits · a unit call counts its budget.inner_steps). */
  readonly steps: number;
  /** Upper bound of brain (model) calls of this graph's own nodes — the same sum over `brain_types`. */
  readonly brainCalls: number;
  /** Unit calls (`call:`) whose inner brain calls are not resolved here — the card says «unknown» instead of 0. */
  readonly unitCalls: number;
}

/** Upper-bound cost of a v2 draft, read from the draft itself (no price table, no model id). null = not a v2 graph. */
export function estimateGraphCost(yaml: string, policy: AlternativesPolicy): CostEstimate | null {
  let doc: unknown;
  try { doc = parse(yaml); } catch { return null; }
  const nodes = (doc as { nodes?: unknown } | null)?.nodes;
  if (!Array.isArray(nodes)) return null;
  let steps = 0; let brainCalls = 0; let unitCalls = 0;
  for (const raw of nodes) {
    const node = (raw ?? {}) as { type?: unknown; max_visits?: unknown; call?: unknown; budget?: { inner_steps?: unknown } };
    const visits = typeof node.max_visits === 'number' && node.max_visits > 0 ? node.max_visits : 1;
    const inner = typeof node.call === 'string' && typeof node.budget?.inner_steps === 'number' ? node.budget.inner_steps : 1;
    steps += visits * inner;
    if (typeof node.call === 'string') unitCalls++;
    if (typeof node.type === 'string' && policy.brainTypes.includes(node.type)) brainCalls += visits;
  }
  return { steps, brainCalls, unitCalls };
}

export interface Alternative {
  readonly label: string;
  readonly result: AuthorResult;
  readonly nodeCount: number;
  readonly cost: CostEstimate | null;
  /** Pickable = every one of the five checks passed. */
  readonly enabled: boolean;
  /** Why a card is disabled — the scope lock reason first when it is the one that failed. */
  readonly disabledReason?: string;
}

export interface AlternativeSet {
  readonly request: string;
  /** The graph the drafts edit (pick applies on top of it) — absent for a brand-new graph. */
  readonly baseYaml?: string;
  readonly alternatives: readonly Alternative[];
}

function nodeCountOf(yaml: string): number {
  try { const nodes = (parse(yaml) as { nodes?: unknown } | null)?.nodes; return Array.isArray(nodes) ? nodes.length : 0; } catch { return 0; }
}

function sameVersion(a: string, b: string): boolean {
  const x = graphV2VersionHash(a); const y = graphV2VersionHash(b);
  return x.ok && y.ok && x.hash === y.hash;
}

function disabledReasonOf(result: AuthorResult): string | undefined {
  if (result.applicable) return undefined;
  const order = ['scope', 'schema', 'cap', 'lint', 'dryRun'] as const;
  for (const name of order) {
    const check = result.checks[name];
    if (!check.pass) return `${name}: ${check.reason ?? 'failed'}`;
  }
  return result.reasons[0] ?? 'not applicable';
}

/** N drafts through the same author door, side by side. Nothing is stored here. */
export async function authorAlternatives(
  input: AuthorInput & { readonly count?: number },
  deps: GraphWizardDeps = {},
  policy: AlternativesPolicy = loadAlternativesPolicy(),
): Promise<AlternativeSet> {
  const count = input.count ?? policy.defaultCount;
  if (!Number.isInteger(count) || count < 1 || count > policy.maxCount) throw new Error(`alternatives: count must be 1..${policy.maxCount}`);
  const alternatives: Alternative[] = [];
  for (let i = 0; i < count; i++) {
    const label = LABELS[i]!;
    const others = alternatives.map((alt) => `${alt.label}: ${alt.nodeCount} nodes`).join(', ');
    const request = count === 1 ? input.request
      : `${input.request}\nAlternative ${label} of ${count}: take an approach distinct from the other alternatives${others ? ` (already drafted — ${others})` : ''}.`;
    const result = await authorGraph({ ...input, request }, deps);
    // A draft with no execution change from the base would make a «pick» that writes nothing — not offered.
    const unchanged = result.applicable && input.currentYaml !== undefined && sameVersion(input.currentYaml, result.draftYaml);
    const reason = unchanged ? 'no change: same version as the current graph' : disabledReasonOf(result);
    alternatives.push({ label, result, nodeCount: nodeCountOf(result.draftYaml), cost: estimateGraphCost(result.draftYaml, policy), enabled: result.applicable && !unchanged, ...(reason ? { disabledReason: reason } : {}) });
  }
  debug.log('canvas.author.alternatives', 'drafted', { count, enabled: alternatives.filter((a) => a.enabled).map((a) => a.label), scopeNodes: input.scope?.nodeIds ?? [] });
  return { request: input.request, ...(input.currentYaml ? { baseYaml: input.currentYaml } : {}), alternatives };
}

export type PickResult =
  | { readonly ok: true; readonly label: string; readonly apply: Extract<CanvasApplyResult, { ok: true }>; readonly ledgerWhy: string }
  | { readonly ok: false; readonly error: 'unknown_alternative' | 'disabled' | 'no_base' | 'no_change' | 'apply_failed'; readonly detail: string; readonly apply?: CanvasApplyResult };

/** «N안 중 k» — the one ledger mark a pick leaves (the unpicked drafts leave nothing else). */
export const pickMark = (count: number, label: string): string => `${count}안 중 ${label}`;

/** Apply ONLY the picked draft (CANVAS-EDIT-DIFF engine). The other drafts are dropped — never written. */
export function pickAlternative(set: AlternativeSet, label: string, edit: { readonly by: string; readonly why: string }, opts: ApplyHistoryOptions = {}): PickResult {
  const picked = set.alternatives.find((alt) => alt.label === label);
  if (!picked) return { ok: false, error: 'unknown_alternative', detail: `no alternative ${label} (have ${set.alternatives.map((a) => a.label).join(', ')})` };
  if (!picked.enabled) return { ok: false, error: 'disabled', detail: picked.disabledReason ?? 'not applicable' };
  if (!set.baseYaml) return { ok: false, error: 'no_base', detail: 'a brand-new graph is saved once first (CGE-SAVE); alternatives apply on top of a stored graph' };
  const ledgerWhy = `${edit.why} · ${pickMark(set.alternatives.length, label)}`;
  const apply = applyCanvasEdit({ baseYaml: set.baseYaml, nextYaml: picked.result.draftYaml, by: edit.by, why: ledgerWhy }, opts);
  if (!apply.ok) return { ok: false, error: 'apply_failed', detail: 'error' in apply ? apply.error : 'failed', apply };
  // Every successful pick leaves exactly one row; a pick that changes nothing is refused, never «ok with 0 rows».
  if (!apply.changed) return { ok: false, error: 'no_change', detail: 'the picked draft is the current version — nothing to apply', apply };
  return { ok: true, label, apply, ledgerWhy };
}

/** In-memory alternatives: only the selected payload crosses the persistence boundary. */
export interface DraftAlternative<T> {
  readonly label: string;
  readonly design: T;
}
