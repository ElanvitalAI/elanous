// COEVO-WEAVE-RECIPE-GRAPH (0.4.22 · 내부 문서 `REALTIME-COMPUTER-USE` §9) — a screen recipe is a weave subgraph.
//   ① a signed recipe@1 (the real recipe store) → recipeToWeave → weaveToRecipe → recipeToWeave is byte-identical and the
//      signature still holds · ▶ Play of the subgraph (the real Play engine + recorded dry-run brain) ends done with input 0.
//   ② 5 edge scenarios (the real WEAVE-PLAY-EDGE-GEN) give a pass-rate number · every scenario the recipe did not finish leaves
//      exactly one repair row in the recipe ledger (<store>/recipe-repairs.jsonl) · every row and Play carry the same run id.
//   E: a subgraph edited after export (a step's target renamed) is refused on import — an edited recipe never comes back.
// Faked: the screen brain (the recorded fixture · dry-run) and the signing key (the scene's own). No shadow mode.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRecipeStore, recipeId, recipeKey, type Recipe } from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import { parseScreenRecordings } from '../../../graph-v2/play/screen-recording.js';
import { RECIPE_REPAIRS_FILE, recipeToWeave, temperRecipe, weaveToRecipe, type RecipeRepairRow } from '../../../rtcu/recipe-weave.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const FIX = join(import.meta.dir, '../../../graph-v2/play/fixtures');
const EDGES = 5;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COEVO-WEAVE-RECIPE-GRAPH',
  title: 'Recipe ↔ weave subgraph round trip is byte-identical · Play dry-run input 0 · 5 edges → pass rate and one repair row per failed edge',
  async run(ctx) {
    const runId = `coevo-recipe-${ctx.engine}-${ctx.seed}`;
    const storeDir = join(ctx.universeRoot, 'recipes');
    const signingKey = `scene-${ctx.seed}-${'k'.repeat(32)}`;
    const store = createRecipeStore(storeDir, signingKey);
    const body = {
      key: recipeKey('Open display settings', 'FixtureSettings'), goal: 'Open display settings', target_app: 'FixtureSettings', revision: 1,
      steps: [
        { verb: 'click' as const, target: { layer: 'ax' as const, role: 'button', name: 'Display' }, expect: { title: 'Settings' } },
        { verb: 'click' as const, target: { layer: 'ax' as const, role: 'button', name: 'Resolution' }, expect: { title: 'Display' } },
      ],
      done: { title: 'Resolution' },
    };
    if (!store.save({ id: recipeId(body), ...body })) return simWorldFailure('save=false', 'the recipe store did not sign the recipe');
    const recipe: Recipe | null = store.load(body.key);
    if (!recipe) return simWorldFailure('load=null', 'the signed recipe did not load back');

    // ① round trip
    const yaml = recipeToWeave(recipe);
    let back: Recipe;
    try { back = weaveToRecipe(yaml, signingKey); } catch (e) { return simWorldFailure(String(e), 'the exported subgraph did not import back'); }
    const again = recipeToWeave(back);
    const roundTrip = { bytes: yaml.length, identical: again === yaml, sameRecipe: JSON.stringify(back) === JSON.stringify(recipe) };
    ctx.recorder.event('coevo.recipe-weave.round-trip', roundTrip);
    if (!roundTrip.identical || !roundTrip.sameRecipe) return simWorldFailure(JSON.stringify(roundTrip), 'recipe → weave → recipe is not byte-identical');

    // ① Play dry-run ⊕ ② edges, one run id
    const recordings = parseScreenRecordings(readFileSync(join(FIX, 'weave-screen-action.screen.json'), 'utf8'));
    const t = await temperRecipe({ recipe, root: join(ctx.universeRoot, 'weave'), storeDir, runId, screenRecordings: recordings, count: EDGES, seed: ctx.seed });
    if (!t.play.ok) return simWorldFailure(t.play.error, `the recipe subgraph was refused by Play: ${t.play.error}`);
    const play = { status: t.play.play.status, inputs: t.play.detail.screenInputs, playId: t.play.play.playId };
    ctx.recorder.event('coevo.recipe-weave.play', play);
    if (play.status !== 'done' || play.inputs !== 0 || !play.playId.startsWith(runId)) return simWorldFailure(JSON.stringify(play), 'Play dry-run of the recipe is not done with input 0 under the run id');
    const ledger = existsSync(t.ledger) ? readFileSync(t.ledger, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as RecipeRepairRow) : [];
    const unfinished = t.report.rows.filter((r) => !r.pass || r.status !== 'done');
    const edges = { count: t.report.count, rate: t.report.rate, recipeRate: t.recipeRate, unfinished: unfinished.map((r) => r.id), ledger: ledger.map((r) => `${r.scenario}→step ${r.step}`),
      ledgerFile: t.ledger.endsWith(RECIPE_REPAIRS_FILE) };
    ctx.recorder.event('coevo.recipe-weave.edges', edges);
    if (t.recipeRate !== (EDGES - unfinished.length) / EDGES) return simWorldFailure(JSON.stringify(edges), 'the recipe pass rate does not count only finished scenarios');
    // a scenario that settled safely on `failed` passes the edge invariants but is NOT a finished recipe — it must show here
    const settledFailed = t.report.rows.filter((r) => r.pass && r.status === 'failed');
    if (!settledFailed.length || !(t.recipeRate < t.report.rate)) return simWorldFailure(JSON.stringify(edges), 'a safely-failed scenario was counted as a finished recipe (or none was played)');
    if (t.report.count !== EDGES || typeof t.report.rate !== 'number' || !Number.isFinite(t.report.rate)) return simWorldFailure(JSON.stringify(edges), `edge batch is not ${EDGES} rows with a pass rate`);
    // every edge Play replays the recorded brain: a pending (needs-human · «녹화 없음») row means the edge never saw the recipe's screen
    if (t.report.rows.some((r) => r.status === 'needs-human')) return simWorldFailure(JSON.stringify(t.report.rows.map((r) => [r.id, r.status])), 'an edge Play ran without the recorded screen brain');
    if (!unfinished.length) return simWorldFailure(JSON.stringify(edges), 'no edge scenario failed — the edges did not shake the recipe');
    if (ledger.length !== unfinished.length || unfinished.some((r) => ledger.filter((l) => l.scenario === r.id && l.playId === r.playId).length !== 1))
      return simWorldFailure(JSON.stringify(edges), 'not exactly one repair row per failed edge in the recipe ledger');
    if (ledger.some((l) => l.runId !== runId || l.recipeId !== recipe.id || !l.suggestion))
      return simWorldFailure(JSON.stringify(ledger), 'a repair row is not tied to this run and recipe');

    // E: an edited subgraph is no recipe — a step target · the flow (an edge) · a node's action input · the entry
    const edits: Record<string, string> = {
      target: yaml.replace('name: Display', 'name: Display2'),
      flow: yaml.replace('done: step-2', 'done: done'),
      input: yaml.replace('goal: Open display settings — click button «Resolution»', 'goal: Delete every file'),
      entry: yaml.replace('entry: step-1', 'entry: step-2'),
    };
    const refused = Object.fromEntries(Object.entries(edits).map(([k, text]) => {
      if (text === yaml) return [k, 'unchanged'];
      try { weaveToRecipe(text, signingKey); return [k, 'accepted']; } catch { return [k, 'refused']; }
    }));
    ctx.recorder.event('coevo.recipe-weave.edited', refused);
    if (Object.values(refused).some((v) => v !== 'refused')) return simWorldFailure(JSON.stringify(refused), 'an edited subgraph came back as a recipe');
    return { ok: true };
  },
}];
