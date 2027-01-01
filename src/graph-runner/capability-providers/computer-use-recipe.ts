import { recipeKey, recipeId, parseRecipe, signOf, unstorable, text } from './signed-recipe-format.js';
export { recipeKey, recipeId, parseRecipe } from './signed-recipe-format.js';
// RTCU-RECIPE-REPLAY — a successful screen run becomes a recipe (steps · target elements · checks) so the same job runs a
// second time with zero model calls. Design: 내부 문서 `SKYDIVE-RESPONSE` §0a ② · REALTIME-COMPUTER-USE.md.
// - First run: the planner (the computer-use capability, dry-run · src/graph-runner/capability-providers/computer-use.ts) plans
//   command lines; each click is pinned to the element under it (layer order API → DOM → accessibility → pixel) and to the
//   screen it expects, then stored.
// - Later runs: every step re-finds its element on the current screen and clicks the element's own centre. Before each step the
//   screen must match (app · title · the element present and on top). Any mismatch stops at once — no click on a guess — and the
//   planner re-plans only the rest from the current screen (dry-run · it is told the screen, the reason and the steps left);
//   whatever the planner returns passes trimToTail first (both re-plan paths: a step mismatch and a failed final check), so
//   steps already done this run are never clicked again and a plan that cannot be aligned runs nothing; the recipe keeps the
//   steps that held and takes the new tail.
// - A stored recipe is signed (HMAC-SHA256 · key in the secret backend, never printed). No key or a bad signature = no replay.
// - Every run leaves one reaction row (path · model calls · ms) for the reaction bench (RTCU-SCENARIO-REACTION-BENCH).
// Consumes the computer-use capability from outside; no new executor. Execution modes other than dry-run open only behind
// RTCU-NATIVE-SCREEN-LEDGER. A typed value that reads as a secret is never stored. No shadow mode.
import { officePromotion, type OfficeRecipePort } from '../../rtcu/office-recipe.js';
import { looksIrreversible, readRenames, screenText, renamedTarget, type Rename } from '../../rtcu/recipe-renames.js';
import { screenStepsOf, compareScreenSteps, readLastCount, keepCount } from '../../rtcu/screen-step-count.js';
import { anchoredElements, captureElementAnchor, sameElementLabel, type ElementAnchor } from '../../rtcu/element-anchor.js';
import { OLD_RECIPE_GUIDE, isOldRecipe } from '../../browser-shared/recipe.js';
import { renderApiPromotionSuggestions, renderReactionBench } from './reaction-bench.js';
import { proposeRecipeApi, type RecipeApiCard } from '../../decide/recipe.js';
import { proposeMacRecipeApi, runMacRecipeApi, type MacRecipeRuntime } from './computer-use-recipe-mac.js';
import type { WindowsRecipeRuntime } from '../../cli/doctor-onboarding.js';
import type { NativeHostOptions } from './computer-use-host-native.js';
import type { GateInputBackend } from '../../../apps/desktop/src/computer-use-engine.js';
import { randomBytes } from 'node:crypto';
import { appendFileSync, constants, copyFileSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { redactSecretText } from '../../debug/secret-redaction.js';
import type { GraphCapabilityProvider } from '../capabilities.js';
import type { InProcessHandlerContext } from '../in-process-registry.js';

function letSaveFinish(ms: number): void {
  // a save in another process is a few file operations: let it finish before looking again
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export const SCREEN_LAYERS = ['api', 'dom', 'ax', 'pixel'] as const;
export type ScreenLayer = typeof SCREEN_LAYERS[number];
export interface ScreenTarget { readonly layer: ScreenLayer; readonly role: string; readonly name: string; readonly anchor?: ElementAnchor }
export interface ScreenElement extends ScreenTarget { readonly box: { readonly x: number; readonly y: number; readonly w: number; readonly h: number } }
export interface ScreenView { readonly app: string; readonly title: string; readonly elements: readonly ScreenElement[] }

export type RecipeStep = (
  | { readonly verb: 'click'; readonly target: ScreenTarget; readonly expect: { readonly title: string } }
  | { readonly verb: 'type'; readonly target: ScreenTarget; readonly text: string; readonly expect: { readonly title: string } }
) & { readonly irreversible?: boolean };

export interface Recipe {
  readonly id: string;
  readonly key: string;
  readonly goal: string;
  readonly target_app: string;
  readonly revision: number;
  readonly steps: readonly RecipeStep[];
  readonly done: { readonly title: string };
  /** HMAC-SHA256 over the canonical recipe with the local signing key: the id alone is a public hash and proves nothing. */
  readonly sig: string;
}

/** The screen seam (RTCU-NATIVE-SCREEN-LEDGER side). `perform` is the host's dry-run executor until the ledger opens modes. */
export interface RecipeDriver {
  readonly mode: string;
  observe(): Promise<ScreenView>;
  perform(line: string, step: RecipeStep): Promise<void>;
}

/** Where a re-plan starts: the current screen (summary), why the stored recipe stopped and the steps it still had. */
export interface RecipeReplanContext {
  readonly title: string;
  readonly visible: readonly string[];
  readonly why: string;
  readonly completedIds?: readonly number[];
  readonly remaining: readonly string[];
}
// One-based positions in the signed sequence distinguish repeated targets. Replacing a
// suffix leaves all completed IDs stable, without changing the stored recipe format.
type Alignment = { readonly mode: 'tail' | 'restate'; readonly stepIds: readonly number[] };
export type RecipePlanner = (request: { goal: string; target_app: string; irreversible?: readonly string[]; from?: RecipeReplanContext }) =>
  Promise<({ ok: true; lines: readonly string[] } & (Alignment | { mode?: never; stepIds?: never })) | { ok: false; reason: string }>;

export type RecipePath = 'model' | 'recipe' | 'replan';
/** Replay repair evidence contains identifiers and fixed reasons, never screen text or planned input. */
export interface ReplayRepair {
  readonly recipeId: string;
  readonly revision: number;
  readonly nextRecipeId?: string;
  readonly nextRevision?: number;
  readonly step: number | null;
  readonly reason: string;
  readonly failureCode?: 'planner-failed' | 'plan-does-not-fit' | 'screen-mismatch';
  readonly action: 'replanned' | 'review-required' | 'screen-retained';
}

/** Issued only after the native ledger acknowledges an applied, UIA-confirmed API replay. */
export interface RecipeApiReceipt {
  readonly badge: 'Verified .NET API';
  readonly step: 1;
  readonly recipeId: string;
  readonly runId: string;
  readonly cmdId: string;
  readonly method: RecipeApiCard['method'];
  readonly verification: 'UIA postcondition confirmed';
}

/** Per-step selection evidence; fixed reasons and layers only, never screen text or typed values. */
export interface LayerDecision {
  readonly step: number;
  readonly phase: 'record' | 'replay' | 'api-replay';
  readonly selected: ScreenLayer | null;
  readonly candidates: readonly ScreenLayer[];
  readonly reason: string;
}
type LayerLedger = (phase: LayerDecision['phase'], selected: ScreenLayer | null, reason: string,
  candidates?: readonly ScreenLayer[]) => void;
const candidateLayers = (view: ScreenView, x: number, y: number): ScreenLayer[] =>
  SCREEN_LAYERS.filter(layer => view.elements.some(e => e.layer === layer && inside(e, x, y)));
const selectionReason = 'First available layer in API > DOM > accessibility > pixel order; last painted within that layer';

export interface ReactionRow {
  readonly recordedAt?: string;
  readonly apiReceipt?: RecipeApiReceipt;
  readonly layerDecisions?: readonly LayerDecision[];
  readonly renames?: readonly { step: number; rename: Rename }[];
  readonly screenWarning?: string;
  readonly repair?: ReplayRepair;
  readonly stages?: { plan: number; observe: number; perform: number };
  readonly mismatches?: number;
  readonly wrongTargets?: number;
  readonly screenFallback?: string;
  readonly runId?: string;
  readonly mode?: string;
  /** The recipe this run replayed or stored; its id changes with its steps. */
  readonly recipeId?: string;
  /** Set only when the run went to an API instead of the screen steps, on Windows and on macOS. */
  readonly method?: string;
  readonly scenario: string;
  readonly key: string;
  readonly attempt: number;
  readonly path: RecipePath;
  readonly modelCalls: number;
  readonly ms: number;
  readonly revision: number;
  readonly outcome: string;
  readonly reason?: string;
}

export interface RecipeStore {
  /** One read decides both. `onOld` is called when a recipe from before recipe@1 is there; it is kept as it is and never run. I/O and JSON decoding failures throw. */
  load(key: string, onOld?: () => void): Recipe | null;
  /** false when there is no signing key: an unsigned recipe is never written. */
  save(recipe: Omit<Recipe, 'sig'>): boolean;
  appendReaction(row: ReactionRow): string | void;
  reactions(): ReactionRow[];
  /** Reserve an attempt before asynchronous work, including across store instances. */
  reserveAttempt?(key: string): number;
  readScreenCount?(key: string): number | null;
  keepScreenCount?(key: string, count: number): void;
}

export interface RecipeRunResult {
  readonly apiReceipt?: RecipeApiReceipt;
  readonly repair?: ReplayRepair;
  readonly promotion?: RecipeApiCard;
  readonly outcome: 'done' | 'failed' | 'rejected' | 'needs-human';
  readonly mode?: string;
  readonly path?: RecipePath;
  readonly reason: string;
  readonly lines: readonly string[];
  readonly modelCalls: number;
  readonly recipe?: Recipe;
  readonly recipeSaved: boolean;
  readonly screenWarning?: string;
  readonly comparisonWarning?: string;
  readonly layerDecisions?: readonly LayerDecision[];
  /** Where a stored recipe stopped matching the screen (step index · why). */
  readonly mismatch?: { readonly at: number; readonly why: string };
}

const MAX_VISIBLE = 24; // not-policy: a screen summary line for the planner, not a budget
const describe = (s: RecipeStep) => `${s.verb} ${s.target.role} «${s.target.name}»`;
const rank = (layer: ScreenLayer) => SCREEN_LAYERS.indexOf(layer);
const sameTarget = sameElementLabel;
const inside = (e: ScreenElement, x: number, y: number) => x >= e.box.x && y >= e.box.y && x < e.box.x + e.box.w && y < e.box.y + e.box.h;
const centre = (e: ScreenElement) => [Math.floor(e.box.x + e.box.w / 2), Math.floor(e.box.y + e.box.h / 2)] as const;

/** The element a point lands on: the highest layer first (API → DOM → accessibility → pixel); within a layer the topmost
 *  (elements are listed in paint order, later = on top), so a popup over a button is what the point lands on. */
export function hitTest(view: ScreenView, x: number, y: number): ScreenElement | undefined {
  return view.elements.map((e, order) => ({ e, order })).filter(({ e }) => inside(e, x, y))
    .sort((a, b) => rank(a.e.layer) - rank(b.e.layer) || b.order - a.order)[0]?.e;
}

export const RECIPE_SIGNING_SECRET_ID = 'computer-use/recipe-hmac';

/** The signing key from the secret backend (made once, 32 random bytes, never leaves the host or the logs). */
export async function recipeSigningKey(create = true): Promise<string | undefined> {
  const { getSecretAsync, setSecretAsync } = await import('../../nexus/config/secrets/index.js');
  const existing = await getSecretAsync(RECIPE_SIGNING_SECRET_ID);
  if (existing || !create) return existing;
  const fresh = randomBytes(32).toString('base64url');
  await setSecretAsync(RECIPE_SIGNING_SECRET_ID, fresh);
  return fresh;
}

export async function openRecipeStore(dir: string): Promise<RecipeStore> {
  return createRecipeStore(dir, await recipeSigningKey().catch(() => undefined));
}

/** Puts a file under a name only if nothing has that name. */
function placeFile(from: string, target: string): boolean {
  try { linkSync(from, target); return true; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    try { copyFileSync(from, target, constants.COPYFILE_EXCL); return true; } catch { return false; } // a disk without hard links
  }
}

const LOOKS = 20, LOOK_GAP_MS = 5;

/** `onLook` runs just before and just after the recipe itself is read; scenes use it to let another process in. */
export function createRecipeStore(dir: string, signingKey: string | undefined, place = placeFile, onLook?: (step: 'before' | 'after') => void): RecipeStore {
  const file = (key: string) => join(dir, `${key}.json`);
  // Changed by every save before it moves a file and after it put one back; never the same twice.
  const moves = (key: string) => join(dir, `${key}.moves`);
  const bench = join(dir, 'reaction.jsonl');
  const loadRecipe = (key: string, onOld?: () => void): Recipe | null => {
    if (!/^recipe-[0-9a-f]+$/.test(key)) return null;
    const read = (path: string) => {
      try { return JSON.parse(readFileSync(path, 'utf8')); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      }
    };
    const beside = () => existsSync(dir) ? readdirSync(dir).filter(name => name.startsWith(`${key}.json.`)).sort() : [];
    const token = () => { try { return readFileSync(moves(key), 'utf8'); } catch { return ''; } };
    // A save in another process moves the file aside and may put it back, and it may stop anywhere for any time. No clock decides:
    // a look counts only if the names beside the recipe and the token are the same after it as before it.
    const state = () => JSON.stringify([token(), beside()]);
    let here: ReturnType<typeof read> = null, aside: unknown[] = [], settled = false;
    for (let look = 0; look < LOOKS && !settled; look++) {
      if (look) letSaveFinish(LOOK_GAP_MS);
      const before = state(), names = beside();
      onLook?.('before');
      here = read(file(key));
      onLook?.('after');
      aside = names.filter(name => name.endsWith('.was')).map(name => read(join(dir, name)));
      settled = state() === before;
    }
    // Never settled: an old recipe may be there, so the person is asked instead of planning over it.
    if (!settled || [here, ...aside].some(doc => doc && isOldRecipe(doc))) { onOld?.(); return null; }
    try { return here && parseRecipe(here, signingKey); } catch { return null; }
  };
  return {
    load: loadRecipe,
    save(recipe) {
      let blocked = !signingKey;
      try { loadRecipe(recipe.key, () => { blocked = true; }); } catch { /* unreadable: replaced as before */ }
      if (blocked || !signingKey) return false;
      mkdirSync(dir, { recursive: true });
      // Another process may swap the file at any moment: take what is there first, look at it, and never write over a name in use.
      const target = file(recipe.key), mark = randomBytes(6).toString('hex'), next = `${target}.${mark}.new`, taken = `${target}.${mark}.was`;
      writeFileSync(next, JSON.stringify({ ...recipe, schema: 'recipe@1', kind: 'screen', sig: signOf(recipe, signingKey) }, null, 2) + '\n');
      writeFileSync(moves(recipe.key), mark);
      let had = true, old = false;
      try { renameSync(target, taken); } catch { had = false; }
      try { old = had && isOldRecipe(JSON.parse(readFileSync(taken, 'utf8'))); } catch { /* unreadable: replaced as before */ }
      const written = !old && place(next, target);
      // Not written: what was there goes back. If that fails too it stays beside the name, and `load` still sees an old one.
      const back = had && (written || place(taken, target));
      if (had) writeFileSync(moves(recipe.key), `${mark}.end`); // before the file aside goes: a reader that missed it looks again
      if (back) rmSync(taken, { force: true });
      rmSync(next, { force: true });
      return written;
    },
    reserveAttempt(key) {
      mkdirSync(dir, { recursive: true });
      let attempt = Math.max(0, ...this.reactions().filter(row => row.key === key).map(row => row.attempt)) + 1;
      for (;;) {
        try { writeFileSync(join(dir, `${key}.attempt-${attempt}`), '', { flag: 'wx' }); return attempt; }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; attempt++; }
      }
    },
    readScreenCount: key => readLastCount(dir, key),
    keepScreenCount: (key, count) => keepCount(dir, key, count),
    appendReaction(row) {
      mkdirSync(dir, { recursive: true });
      appendFileSync(bench, JSON.stringify({ ...row, recordedAt: row.recordedAt ?? new Date().toISOString() }) + '\n');
      if (row.screenWarning) appendFileSync(join(dir, 'screen-step-events.jsonl'), JSON.stringify({
        event: 'screen-steps-increased', key: row.key, scenario: row.scenario, attempt: row.attempt, line: row.screenWarning,
      }) + '\n');
      if (row.repair) appendFileSync(join(dir, 'recipe-repairs.jsonl'), JSON.stringify({
        source: 'replay', scenario: row.scenario, key: row.key, attempt: row.attempt,
        ...(row.runId && { runId: row.runId }), ...row.repair,
      }) + '\n');
      let comparisonWarning: string | undefined;
      try { writeFileSync(join(dir, 'reaction-bench.md'), renderReactionBench(this.reactions())); }
      catch { comparisonWarning = 'Reaction comparison table could not be written; regenerate it from the reaction ledger.'; }
      if (signingKey) {
        writeFileSync(join(dir, 'api-promotion-suggestions.md'), renderApiPromotionSuggestions(suggestApiPromotions(dir, signingKey)));
      }
      return comparisonWarning;
    },
    reactions() {
      if (!existsSync(bench)) return [];
      return readFileSync(bench, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as ReactionRow);
    },
  };
}

export interface ApiPromotionCandidate {
  readonly key: string;
  readonly recipeId: string;
  readonly revision: number;
  readonly app: string;
  readonly goal: string;
  readonly repeats: number;
  readonly steps: readonly string[];
  readonly stepsSummary: string;
  readonly method: RecipeApiCard['method'] | 'api-promotion';
  readonly status: 'candidate' | 'screen-retained';
  readonly reason: string;
}

/** Identify signed UI recipes whose workflow steps have been repeated without a confirmed API promotion. */
export function suggestApiPromotions(dir: string, signingKey: string | undefined, opts: { minRepeats?: number } = {}): ApiPromotionCandidate[] {
  const minRepeats = Math.max(2, Math.floor(opts.minRepeats ?? 2));
  const store = createRecipeStore(dir, signingKey);
  const rows = store.reactions();
  const keys = new Set<string>();
  for (const row of rows) keys.add(row.key);
  const candidates: ApiPromotionCandidate[] = [];
  for (const key of keys) {
    let recipe: Recipe | null;
    try { recipe = store.load(key); } catch { continue; }
    if (!recipe || !recipe.steps.some(step => step.target.layer !== 'api')) continue;
    // A re-planned recipe has other steps and another id: what earlier versions did is not its history.
    const own = rows.filter(row => row.recipeId === recipe.id);
    if (own.some(row => row.outcome === 'done' && row.method)) continue;
    const repeats = own.filter(row => row.outcome === 'done' && !row.method).length;
    if (repeats < minRepeats) continue;
    const retained = own.filter(row => row.repair?.action === 'screen-retained' || row.method).at(-1);
    const steps = recipe.steps.map(describe);
    const latestRunId = own.filter(row => row.runId).at(-1)?.runId ?? recipe.id;
    const card = proposeRecipeApi(recipe, latestRunId);
    candidates.push({
      key,
      recipeId: recipe.id,
      revision: recipe.revision,
      app: recipe.target_app,
      goal: recipe.goal,
      repeats,
      steps,
      stepsSummary: steps.join(' -> '),
      method: card?.method ?? 'api-promotion',
      status: retained ? 'screen-retained' : 'candidate',
      reason: retained?.repair?.reason ?? (retained ? 'API promotion failed; signed screen steps retained' : 'Repeated UI workflow steps ready for API promotion'),
    });
  }
  return candidates;
}

/** The computer-use capability as a planner: one call = one model plan (dry-run). Its context comes from the calling node. */
export function plannerFromProvider(provider: GraphCapabilityProvider,
  context: Pick<InProcessHandlerContext, 'graphId' | 'runId' | 'nodeId' | 'signal'>): RecipePlanner {
  return async ({ goal, target_app, irreversible, from }) => {
    // The capability hands the model one goal line: a re-plan carries the screen, the reason and what is left in it.
    const task = from ? redactSecretText(`${goal} · continue from the current screen «${from.title}» (visible: ${from.visible.join(', ')})`
      + ` · the stored recipe stopped: ${from.why} · still to do: ${from.remaining.join(' → ') || 'only the final check'}`
      + ` · use cmd_id recipe:tail:N for only the remaining steps starting at N=${(from.completedIds?.length ?? 0) + 1}`
      + ' or recipe:restate:N for the whole plan starting at N=1. Increment N by one per command.') : goal;
    const reply = await provider({ ...context, outputs: {}, input: { goal: task, target_app, mode: 'dry-run', ...(irreversible ? { irreversible: [...irreversible] } : {}) } });
    const result = (reply.result ?? {}) as { lines?: unknown; recipeIds?: unknown; stopReason?: unknown };
    if (reply.outcome !== 'done' || !Array.isArray(result.lines) || !result.lines.every(text))
      return { ok: false, reason: `plan ${reply.outcome}: ${String(result.stopReason ?? 'no plan')}` };
    if (from && result.recipeIds !== undefined) {
      const ids = result.recipeIds;
      const mode = Array.isArray(ids) && typeof ids[0] === 'string' ? ids[0].split(':')[1] : undefined;
      if ((mode !== 'tail' && mode !== 'restate') || !Array.isArray(ids)
        || !ids.every(id => typeof id === 'string' && id.startsWith(`recipe:${mode}:`)))
        return { ok: false, reason: 'invalid recipe command IDs' };
      return { ok: true, lines: result.lines, mode, stepIds: ids.map(id => Number(id.split(':')[2])) };
    }
    return { ok: true, lines: result.lines };
  };
}

type Walk = { ok: true; steps: RecipeStep[]; done: { title: string }; storable: boolean } | { ok: false; reason: string; human?: boolean };
/** An irreversible step (its target named in the request's `irreversible` list) runs only after the host confirms it. */
type Asks = (step: RecipeStep, view?: ScreenView) => boolean;
/** `was` = the saved step, when the button has another name now: one question for the two names. */
type Gate = (step: RecipeStep, view: ScreenView, was?: RecipeStep) => Promise<boolean>;
const IRREVERSIBLE = 'irreversible step needs confirmation';

/** Explicit tails never lose a step. A restatement also has to match every historical
 * hit. For untagged plans, retain only the unambiguous screen-based cases. */
export function trimToTail(lines: readonly string[], kept: readonly RecipeStep[], view: ScreenView, seen: readonly ScreenView[],
  alignment?: Partial<Alignment>):
  { ok: true; tail: readonly string[] } | { ok: false; reason: string } {
  if (!lines.length) return { ok: false, reason: 'empty plan' };
  const { mode, stepIds } = alignment ?? {};
  if (mode !== undefined || stepIds !== undefined) {
    const start = mode === 'tail' ? kept.length + 1 : 1;
    if ((mode !== 'tail' && mode !== 'restate') || !Array.isArray(stepIds) || stepIds.length !== lines.length
      || lines.some((_, i) => stepIds[i] !== start + i))
      return { ok: false, reason: 'ambiguous recipe step IDs' };
    if (mode === 'tail') return { ok: true, tail: lines };
  } else {
    if (!kept.length) return { ok: true, tail: lines };
    const click = /^click (-?\d+) (-?\d+)$/.exec(lines[0]!);
    if (!click) return { ok: false, reason: 'cannot align re-plan without a click' };
    const el = hitTest(view, Number(click[1]), Number(click[2]));
    if (el && kept.some(step => sameTarget(step.target, el))) return { ok: false, reason: 're-plan starts on a done target' };
    if (el) return { ok: true, tail: lines };
  }
  if (lines.length <= kept.length) return { ok: false, reason: 're-plan only restates steps already done' };
  for (const [i, step] of kept.entries()) {
    const line = lines[i]!;
    const xy = /^click (-?\d+) (-?\d+)$/.exec(line);
    const screen = seen[i];
    const same = step.verb === 'type' ? line === `type ${step.text}`
      : !!xy && !!screen && (hit => !!hit && sameTarget(hit, step.target))(hitTest(screen, Number(xy[1]), Number(xy[2])));
    if (!same) return { ok: false, reason: `re-plan line ${i + 1} is not the done step ${describe(step)}` };
  }
  // Only explicit IDs can disambiguate another occurrence of a completed target.
  const tail = lines.slice(kept.length);
  const next = /^click (-?\d+) (-?\d+)$/.exec(tail[0] ?? '');
  if (next) {
    const hit = hitTest(view, Number(next[1]), Number(next[2]));
    if (!hit) return { ok: false, reason: 're-plan tail starts on nothing on the current screen' };
    if (!mode && kept.some(step => sameTarget(step.target, hit))) return { ok: false, reason: `re-plan tail starts on a done target ${describe({ verb: 'click', target: hit, expect: { title: view.title } })}` };
  }
  return { ok: true, tail };
}

/** Follow planned lines once, pinning each click to the element under it. A click on nothing is refused before it happens. */
async function record(lines: readonly string[], driver: RecipeDriver, target_app: string, out: string[], gate: Gate, ledger: LayerLedger, asks: Asks): Promise<Walk> {
  const steps: RecipeStep[] = [];
  let focus: ScreenTarget | undefined;
  let storable = true;
  for (const line of lines) {
    const view = await driver.observe();
    if (view.app !== target_app) {
      ledger('record', null, 'Target app is not in front');
      return { ok: false, reason: `left the target app: ${view.app}` };
    }
    const click = /^click (-?\d+) (-?\d+)$/.exec(line);
    const typed = /^type (.+)$/.exec(line);
    let step: RecipeStep;
    if (click) {
      const el = hitTest(view, Number(click[1]), Number(click[2]));
      ledger('record', el?.layer ?? null, el ? selectionReason : 'No layer has an element at the requested point',
        candidateLayers(view, Number(click[1]), Number(click[2])));
      if (!el) return { ok: false, reason: `no element under ${line}` };
      step = { verb: 'click', target: captureElementAnchor(view, el), expect: { title: view.title } };
      focus = step.target;
    } else if (typed && focus) {
      ledger('record', focus.layer, 'Typing retains the layer of the preceding focused target', [focus.layer]);
      if (unstorable(typed[1]!, focus)) storable = false;
      step = { verb: 'type', target: focus, text: typed[1]!, expect: { title: view.title } };
    } else {
      ledger('record', null, 'Unsupported command or no focused target');
      return { ok: false, reason: `unsupported command: ${line.split(' ')[0]}` };
    }
    if (!(await gate(step, view))) return { ok: false, reason: IRREVERSIBLE, human: true };
    out.push(redactSecretText(line));
    await driver.perform(line, step);
    steps.push(asks(step, view) ? { ...step, irreversible: true } : step);
  }
  const end = await driver.observe();
  if (end.app !== target_app) return { ok: false, reason: 'Final screen is outside the target app' };
  if (!steps.length) return { ok: false, reason: 'empty plan' };
  return { ok: true, steps, done: { title: end.title }, storable };
}

type Replay = { ok: true } | { ok: false; at: number; why: string };

/** Replay with zero model calls. Each step must find its element (unique · on top) on the expected screen, else stop there. */
async function replay(recipe: Recipe, driver: RecipeDriver, out: string[], seen: ScreenView[], gate: Gate, ledger: LayerLedger,
  renames: readonly Rename[], used: { step: number; rename: Rename }[]): Promise<Replay> {
  for (const [at, step] of recipe.steps.entries()) {
    const view = await driver.observe();
    const blocked = (why: string): Replay => {
      ledger('replay', null, why);
      return { ok: false, at, why };
    };
    if (view.app !== recipe.target_app) return blocked('other app in front');
    if (view.title !== step.expect.title) return blocked('screen title differs');
    let found = anchoredElements(view, step.target);
    let applied: Rename | undefined;
    if (!found.length && renames.some(row => row.oldName === step.target.name)) {
      const renamed = renamedTarget(renames, step.target, view);
      if (!renamed.ok) return blocked(`rename ${renamed.why}: ${step.target.name}`);
      found = [renamed.element];
      applied = renamed.rename;
    }
    if (found.length !== 1) return blocked(found.length ? 'target ambiguous' : 'target missing');
    const [x, y] = centre(found[0]!);
    const top = hitTest(view, x, y);
    const matches = !!top && top === found[0];
    ledger('replay', matches ? top.layer : null, matches ? selectionReason : 'Stored target is covered by the preferred layer or a later painted element',
      candidateLayers(view, x, y));
    if (!matches) return { ok: false, at, why: 'target covered' };
    const line = step.verb === 'click' ? `click ${x} ${y}` : `type ${step.text}`;
    const actual = applied ? { ...step, target: { ...found[0]!, anchor: undefined } } : step;
    if (!(await gate(actual, view, step))) return { ok: false, at, why: IRREVERSIBLE };
    seen.push(view);
    out.push(line);
    await driver.perform(line, actual);
    if (applied) used.push({ step: at + 1, rename: applied });
  }
  const end = await driver.observe();
  return end.title === recipe.done.title ? { ok: true } : { ok: false, at: recipe.steps.length, why: 'final check differs' };
}

interface WindowsReplay {
  office?: OfficeRecipePort;
  runId: string;
  host: Omit<NativeHostOptions, 'backend'>;
  runtime: WindowsRecipeRuntime;
  allowedApps: readonly string[];
  approve(card: RecipeApiCard): Promise<boolean>;
  signal: AbortSignal;
}

type MacReplay = Omit<WindowsReplay, 'runtime' | 'office'> & { runtime: MacRecipeRuntime };

async function replayApi(card: RecipeApiCard, recipe: Recipe, win: WindowsReplay | MacReplay, request: Parameters<typeof runWithRecipe>[0], attempt: number, graphId: string, onMacFailure: (reason: string) => void) {
  const { screenLedgerPolicy } = await import('../../rtcu/screen-ledger-policy.js');
  if (!win.allowedApps.includes(card.app) || screenLedgerPolicy.blockedApps.some(name => name.toLowerCase() === card.app.trim().toLowerCase())
    || screenLedgerPolicy.maskName.test(card.button)) return 'rejected';
  if (await win.approve(card) !== true) return 'needs-human';
  const { doctorRecipeFunction } = await import('../../cli/doctor-onboarding.js');
  const { createNativeComputerUseHost } = await import('./computer-use-host-native.js');
  const { attachComputerUseSupervisor } = await import('./computer-use-supervisor.js');
  const supervisor = attachComputerUseSupervisor({ runId: card.runId, graphId, nodeId: card.recipeId,
    targetApp: card.app, goal: request.goal, irreversible: request.irreversible ?? [] }, win.host.supervisor);
  const signal = AbortSignal.any([win.signal, supervisor.deadline]);
  const line = 'click ' + card.button;
  let outcome: 'failed' | 'done' = 'failed';
  try {
    const command = { cmd_id: card.runId + '-' + attempt, line };
    const verdict = supervisor.preflight() ?? supervisor.command({ line: 'confirm ' + line })
      ?? supervisor.command(command, { mode: 'drive', signal });
    if (verdict || signal.aborted) return 'failed';
    const mac = 'shortcut' in win.runtime;
    const backend: GateInputBackend = { platform: mac ? 'darwin' : 'win32', async apply(cmd, run, target) {
      if (cmd.targetApp !== card.app || cmd.line !== line) return { applied: false, started: false };
      if ('shortcut' in win.runtime) {
        const result = await runMacRecipeApi(card, win.runtime, run);
        if ('reason' in result && result.reason === 'Shortcuts screen precondition did not match') onMacFailure(result.reason);
        return result;
      }
      if (card.officeVersion) {
        const office = 'office' in win ? win.office : undefined;
        if (!office || !target?.frontmost || run.aborted) return { applied: false, started: false };
        const fresh = officePromotion(recipe, win.runId, office).card;
        if (!fresh || JSON.stringify(fresh) !== JSON.stringify(card)) return { applied: false, started: false };
        const result = await office.save({ method: card.method, version: card.officeVersion, before: card.before, after: card.after, binding: target, signal: run });
        return { applied: !run.aborted && result.confirmed === true && result.title === card.after, started: true };
      }
      return doctorRecipeFunction(card, win.runtime, run, target);
    } };
    const host = createNativeComputerUseHost({ ...win.host, backend });
    const session = await host.bind({ ...request, data: { mode: 'drive' } }, signal, 'drive');
    try {
      const reply = await session.execute(command, signal) as { status?: string; reason?: string };
      if (reply.reason?.includes('secure-desktop')) return 'needs-human';
      if (reply.status === 'applied') outcome = 'done';
    } finally { await session.close(); }
    return outcome;
  } finally { supervisor.close(outcome); }
}

export interface RecipeRunDeps {
  readonly windows?: WindowsReplay;
  readonly mac?: MacReplay;
  /** Host-supervised screen replay metadata; permits drive mode without an API promotion. */
  readonly supervised?: { readonly runId: string };
  readonly store: RecipeStore;
  readonly driver: RecipeDriver;
  readonly planner: RecipePlanner;
  readonly now: () => number;
  /** Bench label; one scenario = one goal on one app. */
  readonly scenario: string;
  /** Project containing the design rename map; never infer it from an app name. */
  readonly project?: string;
  /** Asked before an irreversible step; absent or false = the run stops there (needs-human). */
  readonly confirm?: (step: RecipeStep) => Promise<boolean>;
}

// Custom in-memory stores have no disk reservation; share their reaction reader's identity.
const memoryAttempts = new WeakMap<RecipeStore['reactions'], Map<string, number>>();
function reserveAttempt(store: RecipeStore, key: string): number {
  if (store.reserveAttempt) return store.reserveAttempt(key);
  let attempts = memoryAttempts.get(store.reactions);
  if (!attempts) memoryAttempts.set(store.reactions, attempts = new Map());
  const recorded = store.reactions().filter(row => row.key === key).reduce((max, row) => Math.max(max, row.attempt), 0);
  const next = Math.max(attempts.get(key) ?? 0, recorded) + 1;
  attempts.set(key, next);
  return next;
}

export async function runWithRecipe(request: { goal: string; target_app: string; irreversible?: readonly string[] },
  deps: RecipeRunDeps): Promise<RecipeRunResult> {
  const irreversible = (request.irreversible ?? []).map(word => word.toLowerCase()).filter(Boolean);
  const isIrreversible = (step: RecipeStep) => irreversible.some(word => step.target.name.toLowerCase().includes(word));
  /** Without a mark the name decides («Delete», «결제»); a bare «OK» is decided by what the screen says. */
  const asks: Asks = (step, view) => isIrreversible(step)
    || (step.irreversible ?? looksIrreversible(step.verb, step.target.name, view ? screenText(view) : [step.expect.title]));
  const gateBy = (rule: Asks): Gate => async (step, view, was = step) => !(rule(step, view) || rule(was, view)) || (await deps.confirm?.(step)) === true;
  const gate = gateBy(asks);
  const lines: string[] = [];
  const layerDecisions: LayerDecision[] = [];
  const usedRenames: { step: number; rename: Rename }[] = [];
  const ledger: LayerLedger = (phase, selected, reason, candidates = []) => {
    layerDecisions.push({ step: lines.length + 1, phase, selected, candidates, reason });
  };
  const base = { lines, modelCalls: 0, recipeSaved: false };
  if ('capture' in deps) return { ...base, outcome: 'rejected', reason: 'recipe capture is unsupported' };
  if (deps.windows && deps.mac) return { ...base, outcome: 'rejected', reason: 'Choose one API platform' };
  const api = deps.mac ?? deps.windows;
  const promotionFor = (recipe: Recipe): { card?: RecipeApiCard; reason?: string } => {
    if (deps.mac) return { card: proposeMacRecipeApi(recipe, deps.mac.runId, deps.mac.runtime) };
    if (deps.windows?.office) return officePromotion(recipe, deps.windows.runId, deps.windows.office);
    return { card: deps.windows ? proposeRecipeApi(recipe, deps.windows.runId) : undefined };
  };
  const drive = deps.driver.mode === 'drive' && api;
  const supervisedScreen = deps.driver.mode === 'drive' && !!deps.supervised && !api;
  const shoot = deps.driver.mode === 'shoot' && (await import('../../rtcu/recipe-shoot.js')).isShootDriver(deps.driver);
  if (!drive && !supervisedScreen && !shoot && deps.driver.mode !== 'dry-run') return { ...base, outcome: 'rejected', reason: 'execution modes open after RTCU-NATIVE-SCREEN-LEDGER' };
  const { goal, target_app } = request;
  if (!text(goal) || !text(target_app)) return { ...base, outcome: 'rejected', reason: 'goal or target app invalid' };
  const started = deps.now();
  const stages = { plan: 0, observe: 0, perform: 0 };
  const timed = async <T>(stage: keyof typeof stages, work: () => Promise<T>): Promise<T> => {
    const start = deps.now();
    try { return await work(); } finally { stages[stage] += Math.max(0, deps.now() - start); }
  };
  let lastView: ScreenView | undefined;
  let wrongTargets = 0;
  const performed: { layer: ScreenLayer }[] = [];
  const driver: RecipeDriver = {
    mode: deps.driver.mode,
    observe: async () => {
      const view = await timed('observe', () => deps.driver.observe());
      lastView = view;
      return view;
    },
    perform: async (line, step) => {
      const click = /^click (-?\d+) (-?\d+)$/.exec(line);
      if (click && lastView) {
        const hit = hitTest(lastView, Number(click[1]), Number(click[2]));
        if (!hit || hit.layer !== step.target.layer || hit.role !== step.target.role || hit.name !== step.target.name) {
          wrongTargets++;
        }
      } else if (step.verb === 'type' && lastView) {
        const hasTarget = lastView.elements.some(e => e.layer === step.target.layer && e.role === step.target.role && e.name === step.target.name);
        if (!hasTarget) wrongTargets++;
      }
      await timed('perform', () => deps.driver.perform(line, step));
      performed.push({ layer: step.target.layer });
    },
  };
  const key = recipeKey(goal, target_app);
  let saved: Recipe | null = null;
  let old = false;
  let modelCalls = 0;
  let mismatch: { at: number; why: string } | undefined;
  let failureCode: ReplayRepair['failureCode'];
  let kept: readonly RecipeStep[] = [];
  const readFailure = 'Recipe read failed';
  let proposal: { card?: RecipeApiCard; reason?: string } | undefined;
  let card: RecipeApiCard | undefined;
  let attempt = 0;
  const finish = (r: Omit<RecipeRunResult, 'lines' | 'modelCalls'>): RecipeRunResult => {
    attempt ||= reserveAttempt(deps.store, key);
    const promotion = api && r.recipe && !drive && r.outcome === 'done'
      ? promotionFor(r.recipe).card : undefined;
    const repair: ReplayRepair | undefined = saved && (mismatch || (drive && r.outcome !== 'done')) ? {
      recipeId: saved.id, revision: saved.revision, step: mismatch ? mismatch.at + 1 : null,
      reason: mismatch?.why ?? 'API replay was not confirmed; signed screen steps retained',
      ...(!drive && r.outcome !== 'done' && mismatch && { failureCode: failureCode ?? 'screen-mismatch' }),
      action: drive ? 'screen-retained' : r.recipeSaved ? 'replanned' : 'review-required',
      ...(r.recipeSaved && r.recipe && { nextRecipeId: r.recipe.id, nextRevision: r.recipe.revision }),
    } : undefined;
    const apiReceipt: RecipeApiReceipt | undefined = deps.windows && drive && card && !card.officeVersion && r.outcome === 'done' ? {
      badge: 'Verified .NET API', step: 1, recipeId: card.recipeId, runId: card.runId,
      cmdId: card.runId + '-' + attempt, method: card.method, verification: 'UIA postcondition confirmed',
    } : undefined;
    const count = screenStepsOf(performed);
    const screenWarning = r.outcome === 'done' && deps.store.readScreenCount && deps.store.keepScreenCount
      ? compareScreenSteps(deps.store.readScreenCount(key), count).line : null;
    const runId = api?.runId ?? deps.supervised?.runId;
    const result = { ...r, mode: deps.driver.mode, ...(screenWarning && { screenWarning }), layerDecisions, ...(apiReceipt && { apiReceipt }), ...(promotion && { promotion }), ...(repair && { repair }), lines, modelCalls, ...(mismatch ? { mismatch } : {}) };
    const comparisonWarning = deps.store.appendReaction({ layerDecisions, ...(usedRenames.length && { renames: usedRenames }), ...(screenWarning && { screenWarning }), scenario: deps.scenario, key, attempt, ...(apiReceipt && { apiReceipt }), ...(repair && { repair }),
      // The attempted API call is recorded on every drive run that selected a card — refused, ambiguous and cancelled too.
      mode: deps.driver.mode, ...(runId && { runId }), ...(drive && card && { method: card.method }),
      ...((r.recipe?.id ?? (drive ? saved?.id : undefined)) && { recipeId: r.recipe?.id ?? saved?.id }),
      ...(!drive && { stages, mismatches: mismatch ? 1 : 0, wrongTargets }),
      ...(r.reason === readFailure && { reason: readFailure }),
      ...(api && !drive && r.outcome === 'done' && r.recipe && !promotion && { screenFallback: promotionFor(r.recipe).reason ?? 'No supported API promotion; screen steps retained.' }),
      path: r.path ?? 'model', modelCalls, ms: deps.now() - started, revision: r.recipe?.revision ?? saved?.revision ?? 0, outcome: r.outcome });
    if (r.outcome === 'done' && deps.store.readScreenCount && deps.store.keepScreenCount) deps.store.keepScreenCount(key, count);
    return { ...result, ...(comparisonWarning && { comparisonWarning }) };
  };
  try { saved = deps.store.load(key, () => { old = true; }); }
  catch { return finish({ outcome: 'failed', path: 'recipe', reason: readFailure, recipeSaved: false }); }
  if (old) return { ...base, outcome: 'needs-human', reason: OLD_RECIPE_GUIDE };
  attempt = reserveAttempt(deps.store, key);
  proposal = api && saved && saved.key === key ? promotionFor(saved) : undefined;
  card = proposal?.card;
  if (drive) {
    let outcome: RecipeRunResult['outcome'] = 'rejected';
    ledger('api-replay', card ? 'api' : null, card
      ? `Supported API promotion selected; approval and ${deps.mac ? 'screen postcondition' : card.officeVersion ? 'effect' : 'UIA'} verification still required`
      : 'No supported API promotion; screen recipe retained', card ? ['api'] : []);
    if (card) {
      try { outcome = await replayApi(card, saved!, drive, request, attempt, deps.scenario,
        reason => ledger('api-replay', 'api', reason, ['api'])); }
      catch { outcome = 'failed'; }
    }
    return finish({ outcome, path: 'recipe', recipeSaved: false,
      reason: outcome === 'done' ? (card?.officeVersion ? 'COM replay confirmed' : 'API replay confirmed by screen observation')
        : proposal?.reason ?? 'API replay stopped. Review the recipe and screen ledger.' });
  }
  const seen: ScreenView[] = [];
  if (saved) {
    let renames: Rename[] = [];
    try { if (deps.project) renames = readRenames(deps.project); }
    catch { return finish({ outcome: 'needs-human', path: 'recipe', reason: 'Cannot read design rename map', recipe: saved, recipeSaved: false }); }
    let run: Replay;
    try { run = await replay(saved, driver, lines, seen, gate, ledger, renames, usedRenames); }
    catch { return finish({ outcome: 'failed', path: 'recipe', reason: 'Screen driver failed', recipeSaved: false }); }
    if (run.ok) return finish({ outcome: 'done', path: 'recipe', reason: 'recipe replayed', recipe: saved, recipeSaved: false });
    if (run.why === IRREVERSIBLE || run.why.startsWith('rename ')) return finish({ outcome: 'needs-human', path: 'recipe', reason: run.why, recipe: saved, recipeSaved: false });
    mismatch = { at: run.at, why: run.why };
    kept = saved.steps.slice(0, run.at);
  }
  if (shoot) return finish({ outcome: 'failed', path: 'recipe', recipeSaved: false,
    reason: mismatch?.why ?? 'needs-recipe' });
  const path: RecipePath = saved ? 'replan' : 'model';
  let from: RecipeReplanContext | undefined;
  let here: ScreenView | undefined;
  if (saved && mismatch) {
    const view = here = await driver.observe();
    from = { title: view.title, why: mismatch.why, remaining: saved.steps.slice(mismatch.at).map(describe),
      ...(kept.length ? { completedIds: kept.map((_, i) => i + 1) } : {}),
      visible: view.elements.filter(e => e.layer !== 'pixel').slice(0, MAX_VISIBLE).map(e => `${e.role} «${e.name}»`) };
  }
  modelCalls += 1;
  const plan = await timed('plan', () => deps.planner({ goal, target_app, ...(irreversible.length ? { irreversible } : {}), ...(from ? { from } : {}) })).catch(() => ({ ok: false as const, reason: 'Planner failed' }));
  if (!plan.ok) { failureCode = 'planner-failed'; return finish({ outcome: 'failed', path, reason: plan.reason, recipeSaved: false }); }
  const trimmed = here ? trimToTail(plan.lines, kept, here, seen, plan) : { ok: true as const, tail: plan.lines };
  if (!trimmed.ok) { failureCode = 'plan-does-not-fit'; return finish({ outcome: 'failed', path, reason: trimmed.reason, recipeSaved: false }); }
  const remaining = saved && mismatch ? saved.steps.slice(mismatch.at) : [];
  const markedTail = remaining.some(step => asks(step));
  const markReplanned: Asks = (step, view) => asks(step, view) || (markedTail && (() => {
    const matches = remaining.filter(old => old.verb === step.verb && old.target.layer === step.target.layer
      && old.target.role === step.target.role && old.target.name === step.target.name);
    return !matches.length || matches.some(step => asks(step));
  })());
  let walk: Walk;
  try { walk = await record(trimmed.tail, driver, target_app, lines, gateBy(markReplanned), ledger, markReplanned); }
  catch { return finish({ outcome: 'failed', path, reason: 'Screen driver failed', recipeSaved: false }); }
  if (!walk.ok) return finish({ outcome: walk.human ? 'needs-human' : 'failed', path, reason: walk.reason, recipeSaved: false });
  if (!walk.storable) return finish({ outcome: 'done', path, reason: 'a typed value looks like a secret; recipes never store one', recipeSaved: false });
  const body = { key, goal, target_app, revision: (saved?.revision ?? 0) + 1, steps: [...kept, ...walk.steps], done: walk.done };
  const unsigned = { id: recipeId(body), ...body };
  if (!deps.store.save(unsigned)) return finish({ outcome: 'done', path, reason: 'recipe not stored: no signing key, or another file took its place', recipeSaved: false });
  let recipe: Recipe | null;
  try { recipe = deps.store.load(key); }
  catch { return finish({ outcome: 'failed', path, reason: readFailure, recipeSaved: false }); }
  if (!recipe) return finish({ outcome: 'failed', path, reason: 'recipe read-back failed', recipeSaved: false });
  return finish({ outcome: 'done', path, reason: saved ? 'recipe updated after re-plan' : 'recipe recorded', recipe, recipeSaved: true });
}
