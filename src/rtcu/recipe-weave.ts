// COEVO-WEAVE-RECIPE-GRAPH · 내부 문서 `REALTIME-COMPUTER-USE` §9 — Skydive ↔ Weave: a screen recipe IS a weave subgraph.
//
// S: RTCU-RECIPE-REPLAY stores a successful screen run as a signed recipe@1 (steps · target elements · checks) and replays it
//    with zero model calls; RTCU-WEAVE-PLAY-NODE lets a weave «화면 행동» node be previewed under ▶ Play (recorded dry-run · input 0).
// C: the two never met — a recipe could not be opened on the canvas, and the weave edge generator (WEAVE-PLAY-EDGE-GEN) that
//    shakes a graph with failures and delays never shook a recipe, so a recipe only learnt about a broken step on a real screen.
// Q: how does one recipe become a subgraph and come back unchanged, and how do edge failures turn into recipe repairs?
// A: `recipeToWeave` writes one `computer-use.run@1` node per step (the step and the recipe's signed facts in `with:`) chained on
//    `done`; `weaveToRecipe` reads it back and re-checks the signature (an edited subgraph is no recipe) — export → import →
//    export is byte-identical. `temperRecipe` plays the subgraph dry-run (recorded brain · input 0), runs N edge scenarios, and
//    writes one repair suggestion row per failed scenario into the recipe ledger (`<store>/recipe-repairs.jsonl`), all under
//    the caller's run id. Observed screen faults also rehearse the remaining steps after the outage. The stored recipe stays unchanged.
// 세 얼굴: 관측 = the Play (status · screen inputs) ⊕ the edge report (pass rate) / 판단 근거 = the edge invariants over each
//          Play's own facts / 수복과 인계 = one repair row per failed edge, naming the step, the axis and the Play id.
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { looksIrreversible } from './recipe-renames.js';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import {
  parseRecipe, type Recipe, type RecipeStep,
} from '../graph-runner/capability-providers/computer-use-recipe.js';
import { judgeEdgeInvariants, runEdgeScenarios } from '../graph-v2/play/edges.js';
import { playWeave, type PlayWeaveOutcome } from '../graph-v2/play/play.js';
import { SCREEN_ACTION_CONTRACT, type ScreenRecording } from '../graph-v2/play/screen-recording.js';
import type { EdgeAxis, EdgeReport } from '../nexus/api/weave-play-wire.js';

export class RecipeWeaveError extends Error {}

const stepNode = (i: number) => `step-${i + 1}`;
const describe = (s: RecipeStep) => `${s.verb} ${s.target.role} «${s.target.name}»`;

/** The weave subgraph of one recipe (graph v2 YAML · deterministic text: the same recipe always gives the same bytes). */
export function recipeToWeave(recipe: Recipe): string {
  const nodes = recipe.steps.map((s, i) => ({
    id: stepNode(i),
    type: 'computer-use',
    requires: SCREEN_ACTION_CONTRACT,
    ...(s.irreversible !== undefined ? { irreversible: s.irreversible } : looksIrreversible(s.verb, s.target.name, [s.expect.title]) ? { irreversible: true } : {}),
    with: {
      goal: `${recipe.goal} — ${describe(s)}`,
      target_app: recipe.target_app,
      step: { verb: s.verb, layer: s.target.layer, role: s.target.role, name: s.target.name, ...(looksIrreversible(s.verb, s.target.name, [s.expect.title]) && s.irreversible !== undefined ? { irreversible: s.irreversible } : {}), ...(s.target.anchor && { anchor: s.target.anchor }), expect_title: s.expect.title, ...(s.verb === 'type' ? { text: s.text } : {}) },
      ...(i === 0 ? { recipe: { id: recipe.id, key: recipe.key, goal: recipe.goal, revision: recipe.revision, done_title: recipe.done.title, sig: recipe.sig } } : {}),
    },
  }));
  const edges = recipe.steps.map((_, i) => ({
    from: stepNode(i), on: 'outcome',
    map: { done: i + 1 < recipe.steps.length ? stepNode(i + 1) : 'done', failed: 'failed', 'needs-human': 'needs-human', rejected: 'failed' },
  }));
  return stringifyYaml({
    apiVersion: 'elanous.dev/graph/v2',
    graph: { id: `recipe-${recipe.id.replace(/^rcp-/, '')}`, version: `${recipe.revision}.0.0`, layer: 'flow', purpose: `Screen recipe «${recipe.goal}» on ${recipe.target_app}` },
    entry: stepNode(0),
    terminal: ['done', 'failed', 'needs-human'],
    nodes, edges,
  }, { lineWidth: 0 });
}

/** A screen-run draft is not a signed recipe export: input values are never retained.
 * Treat every typed step as sensitive because recipe@1 does not retain field visibility. */
export function screenRunRecipeDraft(recipe: Recipe, maskedSteps: ReadonlySet<number> = new Set()): { yaml: string } | { error: string } {
  const doc = parseYaml(recipeToWeave(recipe)) as { nodes: Array<Record<string, any>>; edges: Array<Record<string, any>> };
  const typedValues = recipe.steps.flatMap(step => step.verb === 'type' && step.text ? [step.text] : []);
  let changed = false;
  for (let i = 0; i < recipe.steps.length; i++) {
    if (recipe.steps[i]!.verb !== 'type' && !maskedSteps.has(i)) continue;
    changed = true;
    const id = doc.nodes[i]!.id;
    doc.nodes[i] = { id, type: 'hitl', with: { approval: 'The person types this. Continue?' }, hitl: { options: [
      { key: 'y', exit: 'approved' }, { key: 'N', exit: 'rejected', default: true },
    ] } };
    const next = i + 1 < recipe.steps.length ? doc.nodes[i + 1]!.id : 'done';
    doc.edges[i] = { from: id, on: 'outcome', map: { approved: next, rejected: 'failed' } };
  }
  // The signature is no longer a statement about this edited draft.
  if (changed && doc.nodes[0]?.with) delete doc.nodes[0].with.recipe;
  const yaml = stringifyYaml(doc, { lineWidth: 0 });
  if (typedValues.some(value => yaml.includes(value))) return { error: 'The draft could not be made without a private value.' };
  return { yaml };
}

const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The recipe a subgraph carries — refused unless every step node is there in chain order and the signature still holds. */
export function weaveToRecipe(yaml: string, signingKey: string | undefined): Recipe {
  const doc = parseYaml(yaml) as unknown;
  if (!obj(doc) || !Array.isArray(doc.nodes) || !doc.nodes.length) throw new RecipeWeaveError('not a recipe subgraph: no nodes');
  const nodes = doc.nodes as unknown[];
  const meta = obj(nodes[0]) && obj(nodes[0].with) && obj(nodes[0].with.recipe) ? nodes[0].with.recipe : null;
  if (!meta) throw new RecipeWeaveError('not a recipe subgraph: the entry node carries no recipe');
  const steps = nodes.map((n, i) => {
    if (!obj(n) || n.id !== stepNode(i) || n.requires !== SCREEN_ACTION_CONTRACT || !obj(n.with) || !obj(n.with.step)) throw new RecipeWeaveError(`node ${i + 1} is not recipe step ${stepNode(i)}`);
    const s = n.with.step;
    // The card of a step without a mark carries one made from its words; the signed step said nothing.
    const mark = typeof s.name === 'string' && looksIrreversible(s.verb, s.name, [String(s.expect_title)]) ? s.irreversible : n.irreversible;
    return { verb: s.verb, target: { layer: s.layer, role: s.role, name: s.name, ...(s.anchor !== undefined ? { anchor: s.anchor } : {}) }, ...(s.verb === 'type' ? { text: s.text } : {}), expect: { title: s.expect_title }, ...(mark !== undefined ? { irreversible: mark } : {}) };
  });
  const target = obj(nodes[0]) && obj(nodes[0].with) ? nodes[0].with.target_app : undefined;
  const recipe = parseRecipe({ schema: 'recipe@1', kind: 'screen', id: meta.id, key: meta.key, goal: meta.goal, target_app: target, revision: meta.revision, steps, done: { title: meta.done_title }, sig: meta.sig }, signingKey);
  if (!recipe) throw new RecipeWeaveError('the subgraph is not this recipe any more (edited, unsigned or signed with another key)');
  // the signature covers the steps; the rest of the graph (entry · terminals · edges · every node's goal and target app) must be
  // exactly what this recipe exports — an edited flow or action input is no recipe either
  // One thing may be missing: the mark we now make from a button's words, on a step whose signature has none. A weave exported
  // before a word was known lacks it. The recipe we return asks at that step all the same.
  const exported = parseYaml(recipeToWeave(recipe));
  recipe.steps.forEach((step, i) => {
    const node = nodes[i];
    if (step.irreversible === undefined && obj(node) && !('irreversible' in node)) delete exported.nodes[i].irreversible;
  });
  if (!isDeepStrictEqual(doc, exported)) throw new RecipeWeaveError('the subgraph flow or node inputs were edited after export — not this recipe');
  return recipe;
}

/** One repair suggestion: the step a failed edge scenario hit and what to change there. */
export interface RecipeRepairRow {
  readonly runId: string;
  readonly recipeId: string;
  readonly key: string;
  readonly revision: number;
  readonly scenario: string;
  readonly axis: EdgeAxis;
  /** One-based recipe step (null = the whole recipe: trigger or clock). */
  readonly step: number | null;
  readonly playId: string;
  readonly suggestion: string;
  /** Rehearsal only. The original failure still counts against recipeRate. */
  readonly recovery?: {
    readonly fault: string;
    readonly playId: string | null;
    readonly replayed: readonly string[];
    readonly inputs: number | null;
    readonly recovered: boolean;
    readonly error?: string;
  };
}

const SUGGEST: Record<EdgeAxis, (what: string) => string> = {
  'node-fail': (w) => `${w}: on a failed step stop and re-plan the tail from here (keep the steps before it)`,
  'node-timeout': (w) => `${w}: wait for the expected screen title before acting, and stop when it does not come`,
  'flaky-boundary': (w) => `${w}: re-observe the screen and retry this step once before stopping`,
  'empty-trigger': (w) => `${w}: refuse to start without the goal's inputs instead of acting on an empty request`,
  'clock-skew': (w) => `${w}: do not depend on the wall clock — check the screen state instead`,
};

/** Failed edge rows → repair rows: one per scenario the recipe did not finish (status ≠ done) or that broke an invariant ·
 *  a scenario the recipe finished cleanly suggests nothing. The pass rate stays the edge report's own (invariants). */
export function recipeRepairs(recipe: Recipe, report: EdgeReport, runId: string): RecipeRepairRow[] {
  return report.rows.filter((r) => !r.pass || r.status !== 'done').map((r) => {
    const m = /^step-(\d+)$/.exec(r.target);
    const step = m ? Number(m[1]) : null;
    const what = step ? `step ${step} (${describe(recipe.steps[step - 1]!)})` : 'recipe';
    return { runId, recipeId: recipe.id, key: recipe.key, revision: recipe.revision, scenario: r.id, axis: r.axis, step, playId: r.playId, suggestion: SUGGEST[r.axis](what) };
  });
}

export const RECIPE_REPAIRS_FILE = 'recipe-repairs.jsonl';

export interface TemperResult {
  readonly play: PlayWeaveOutcome;
  readonly report: EdgeReport;
  /** Share of edge scenarios the recipe FINISHED (done) with every invariant held — the report's own rate counts a clean
   *  `failed` terminal as a pass (safe settle), which says nothing about the recipe getting its job done. */
  readonly recipeRate: number;
  readonly repairs: readonly RecipeRepairRow[];
  readonly ledger: string;
}

/** ▶ Play the recipe's subgraph (dry-run · recorded brain) and shake it with N edge scenarios; failed rows → the recipe ledger. */
export async function temperRecipe(input: {
  readonly recipe: Recipe; readonly root: string; readonly storeDir: string; readonly runId: string;
  readonly screenRecordings: readonly ScreenRecording[]; readonly count: number; readonly seed: number;
}): Promise<TemperResult> {
  const yaml = recipeToWeave(input.recipe);
  const play = await playWeave({ yaml, root: input.root, screenRecordings: input.screenRecordings, by: 'recipe-weave', playId: `${input.runId}-play` });
  const faults = new Map<string, string>();
  const report = await runEdgeScenarios({ yaml, root: input.root, set: { name: 'recipe' }, count: input.count, seed: input.seed,
    batch: input.runId, screenRecordings: input.screenRecordings,
    onPlayed(scenario, detail) {
      const failed = detail.calls.find(c => c.nodeId === scenario.target && c.key === SCREEN_ACTION_CONTRACT && !c.ok);
      if (failed && detail.screenInputs === 0) faults.set(scenario.id, failed.answer);
    },
  });
  const repairs: RecipeRepairRow[] = [];
  for (const row of recipeRepairs(input.recipe, report, input.runId)) {
    const fault = faults.get(row.scenario);
    if (!fault || !row.step) {
      repairs.push(row);
      continue;
    }
    // The injected outage has ended. Resume from the failed hand using only the saved prefix.
    const step = row.step;
    const retry = await playWeave({
      yaml, root: input.root, screenRecordings: input.screenRecordings, by: 'recipe-recovery',
      setOverride: { name: 'Recovery', seed: input.seed },
      ...(step > 1 ? { from: stepNode(step - 1), recordedPlayId: row.playId } : {}),
    }).catch((error: unknown) => ({
      ok: false as const, error: error instanceof Error ? error.message : String(error),
    }));
    if (!retry.ok) {
      repairs.push({ ...row, recovery: { fault, playId: null, replayed: [], inputs: null, recovered: false, error: retry.error } });
      continue;
    }
    const { detail, play } = retry;
    const replayed = detail.calls.filter(c => c.key === SCREEN_ACTION_CONTRACT && c.ok && c.answer === 'replay').map(c => c.nodeId);
    const tail = input.recipe.steps.slice(step - 1).map((_, i) => stepNode(step - 1 + i));
    const recovered = play.status === 'done' && detail.screenInputs === 0 && isDeepStrictEqual(replayed, tail)
      && Object.values(judgeEdgeInvariants(play.status, detail)).every(Boolean);
    repairs.push({ ...row, recovery: { fault, playId: play.playId, replayed, inputs: detail.screenInputs ?? null, recovered } });
  }
  mkdirSync(input.storeDir, { recursive: true });
  const ledger = join(input.storeDir, RECIPE_REPAIRS_FILE);
  for (const row of repairs) appendFileSync(ledger, `${JSON.stringify(row)}\n`);
  const recipeRate = report.count ? report.rows.filter((r) => r.pass && r.status === 'done').length / report.count : 0;
  return { play, report, recipeRate, repairs, ledger };
}
