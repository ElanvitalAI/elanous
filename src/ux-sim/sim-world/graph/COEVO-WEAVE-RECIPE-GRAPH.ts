// COEVO-WEAVE-RECIPE-GRAPH (0.4.22 · 내부 문서 `REALTIME-COMPUTER-USE` §9) — a screen recipe is a weave subgraph.
//   ① a signed recipe@1 (the real recipe store) → recipeToWeave → weaveToRecipe → recipeToWeave is byte-identical and the
//      signature still holds · ▶ Play of the subgraph (the real Play engine + recorded dry-run brain) ends done with input 0.
//   ② 5 edge scenarios (the real WEAVE-PLAY-EDGE-GEN) give a pass-rate number · every scenario the recipe did not finish leaves
//      exactly one repair row in the recipe ledger (<store>/recipe-repairs.jsonl) · every row and Play carry the same run id.
//   E: a subgraph edited after export (a step's target renamed) is refused on import — an edited recipe never comes back.
// Faked: the screen brain (the recorded fixture · dry-run) and the signing key (the scene's own). No shadow mode.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRecipeStore, recipeId, recipeKey, runWithRecipe, type Recipe } from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import { parse as parseYaml } from 'yaml';
import { playWeave } from '../../../graph-v2/play/play.js';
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

    // E1.1: exercise actual approval, recording, signing, loading and export.
    const markedStore = createRecipeStore(join(ctx.universeRoot, 'marked-recipes'), signingKey);
    let screen = 0;
    const confirmed: string[] = [];
    const recorded = await runWithRecipe({ goal: body.goal, target_app: body.target_app, irreversible: ['resolution'] }, {
      store: markedStore, scenario: `${runId}-record`, now: () => 0,
      planner: async () => ({ ok: true, lines: ['click 5 5', 'click 5 5'] }),
      confirm: async step => { confirmed.push(step.target.name); return true; },
      driver: { mode: 'dry-run', async observe() { return {
        app: body.target_app, title: ['Settings', 'Display', 'Resolution'][screen]!,
        elements: screen < 2 ? [{ layer: 'ax' as const, role: 'button', name: ['Resolution', 'Display'][screen]!, box: { x: 0, y: 0, w: 10, h: 10 } }] : [],
      }; }, async perform() { screen++; } },
    });
    const marked = markedStore.load(body.key);
    const markedGraph = marked ? parseYaml(recipeToWeave(marked)) : null;
    const observed = { outcome: recorded.outcome, recipeSaved: recorded.recipeSaved, confirmed, saved: marked?.steps.map(step => step.irreversible ?? null) ?? [], irreversible: markedGraph?.nodes?.map((node: { irreversible?: boolean }) => node.irreversible ?? null) ?? [] };
    const expected = { outcome: 'done', recipeSaved: true, confirmed: ['Resolution'], saved: [true, null], irreversible: [true, null] };
    const cases: { part: string; event: unknown; expect: unknown }[] = [
      { part: 'E1.1 irreversible marker is missing', event: observed, expect: expected },
    ];

    // Replay and round-trip through the real store and driver.
    const replayMarked = async (source: Recipe | null, dir: string) => {
      const replayStore = createRecipeStore(join(ctx.universeRoot, dir), signingKey);
      if (!source || !replayStore.save(source)) return { outcome: 'missing', asked: [] as string[], performed: 0 };
      let index = 0;
      const asked: string[] = [];
      const result = await runWithRecipe({ goal: body.goal, target_app: body.target_app }, {
        store: replayStore, scenario: dir, now: () => 0,
        planner: async () => ({ ok: false, reason: 'unexpected planner' }),
        confirm: async step => { asked.push(step.target.name); return true; },
        driver: { mode: 'dry-run', async observe() { return {
          app: body.target_app, title: ['Settings', 'Display', 'Resolution'][index]!,
          elements: index < 2 ? [{ layer: 'ax' as const, role: 'button', name: ['Resolution', 'Display'][index]!, box: { x: 0, y: 0, w: 10, h: 10 } }] : [],
        }; }, async perform() { index++; } },
      });
      return { outcome: result.outcome, asked, performed: index };
    };
    const markedReplay = await replayMarked(marked, 'marked-replay');
    const markedBack = marked ? weaveToRecipe(recipeToWeave(marked), signingKey) : null;
    const roundReplay = await replayMarked(markedBack, 'marked-round-replay');
    cases.push(
      { part: 'C1 replay asks again', event: markedReplay, expect: { outcome: 'done', asked: ['Resolution'], performed: 2 } },
      { part: 'C1 weave round-trip asks again', event: roundReplay, expect: { outcome: 'done', asked: ['Resolution'], performed: 2 } },
    );

    // An unknown re-planned target must be approved before any input or save.
    let replanPerformed = 0;
    const replanAsked: string[] = [];
    const beforeReplan = JSON.stringify(markedStore.load(body.key));
    const replanned = await runWithRecipe({ goal: body.goal, target_app: body.target_app }, {
      store: markedStore, scenario: `${runId}-replan`, now: () => 0,
      planner: async () => ({ ok: true, lines: ['click 5 5'] }),
      confirm: async step => { replanAsked.push(step.target.name); return false; },
      driver: { mode: 'dry-run', async observe() { return { app: body.target_app, title: 'Changed',
        elements: [{ layer: 'ax' as const, role: 'button', name: 'Unknown', box: { x: 0, y: 0, w: 10, h: 10 } }] }; },
        async perform() { replanPerformed++; } },
    });
    cases.push({ part: 'E1 replan unknown must ask before performing or saving',
      event: [replanned.outcome, replanAsked, replanPerformed, replanned.recipeSaved, JSON.stringify(markedStore.load(body.key)) === beforeReplan],
      expect: ['needs-human', ['Unknown'], 0, false, true] });

    // Old signatures cover an absent field. Replay and Play derive the gate without modifying it.
    for (const name of ['삭제', 'Send', 'Next']) {
      const legacyStore = createRecipeStore(join(ctx.universeRoot, `legacy-${name}`), signingKey);
      const legacyBody = { key: recipeKey(`Legacy ${name}`, body.target_app), goal: `Legacy ${name}`, target_app: body.target_app,
        revision: 1, steps: [{ verb: 'click' as const, target: { layer: 'ax' as const, role: 'button', name }, expect: { title: 'Before' } }], done: { title: 'After' } };
      if (!legacyStore.save({ id: recipeId(legacyBody), ...legacyBody })) throw new Error('legacy save failed');
      const legacy = legacyStore.load(legacyBody.key)!;
      let count = 0; const asked: string[] = [];
      const result = await runWithRecipe({ goal: legacyBody.goal, target_app: body.target_app }, {
        store: legacyStore, scenario: `${runId}-${name}`, now: () => 0,
        planner: async () => ({ ok: false, reason: 'unexpected planner' }),
        confirm: async step => { asked.push(step.target.name); return true; },
        driver: { mode: 'dry-run', async observe() { return { app: body.target_app, title: count ? 'After' : 'Before',
          elements: count ? [] : [{ layer: 'ax' as const, role: 'button', name, box: { x: 0, y: 0, w: 10, h: 10 } }] }; }, async perform() { count++; } },
      });
      const legacyYaml = recipeToWeave(legacy);
      const backLegacy = weaveToRecipe(legacyYaml, signingKey);
      const legacyPlay = await playWeave({ yaml: legacyYaml, root: join(ctx.universeRoot, `legacy-play-${name}`) });
      const risky = name !== 'Next';
      cases.push({ part: `C2 legacy ${name}`, event: [result.outcome, asked, count, JSON.stringify(backLegacy) === JSON.stringify(legacy), legacyPlay.ok ? legacyPlay.play.status : 'error', legacyPlay.ok ? legacyPlay.play.pausedAt ?? null : null],
        expect: ['done', risky ? [name] : [], 1, true, risky ? 'paused' : 'needs-human', risky ? 'step-1' : null] });
    }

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
    const replay = await temperRecipe({ recipe, root: join(ctx.universeRoot, 'repeat-weave'), storeDir: join(ctx.universeRoot, 'repeat-recipes'), runId, screenRecordings: recordings, count: EDGES, seed: ctx.seed });
    const markedYaml = marked ? recipeToWeave(marked) : '';
    const markedPlay = marked ? await playWeave({ yaml: markedYaml, root: join(ctx.universeRoot, 'marked-weave'), screenRecordings: recordings }) : null;
    const resumed = markedPlay?.ok && markedPlay.play.status === 'paused'
      ? await playWeave({ yaml: markedYaml, root: join(ctx.universeRoot, 'marked-weave'), screenRecordings: recordings, continuePlayId: markedPlay.play.playId }) : null;
    const receiptPath = join(ctx.universeRoot, 'weave', 'weave-play', `${runId}-play`, 'receipt.json');
    const receipt = existsSync(receiptPath) ? JSON.parse(readFileSync(receiptPath, 'utf8')) as { playId?: string; status?: string } : null;
    const owned = unfinished.map(r => ledger.filter(l => l.runId === runId && l.recipeId === recipe.id && l.scenario === r.id && l.playId === r.playId).length);
    let extraAccepted = false, validAccepted = false;
    try { weaveToRecipe(`${yaml}\nunknown_scene_field: true\n`, signingKey); extraAccepted = true; } catch { /* expected refusal */ }
    try { validAccepted = JSON.stringify(weaveToRecipe(yaml, signingKey)) === JSON.stringify(recipe); } catch { /* observed below */ }
    cases.push(
      { part: 'E1.2 Play did not stop before irreversible node', event: markedPlay?.ok ? [markedPlay.play.status, markedPlay.play.pausedAt ?? null, markedPlay.detail.calls.filter(c => c.nodeId === markedGraph?.nodes?.[0]?.id).length, resumed?.ok ? resumed.play.status : null, resumed?.ok ? resumed.detail.calls.filter(c => c.nodeId === markedGraph?.nodes?.[1]?.id).length : null] : [null, null, null, null, null], expect: ['paused', 'step-1', 0, 'done', 1] },
      { part: 'C1.1 recipe round trip differs', event: [again, JSON.stringify(back)], expect: [yaml, JSON.stringify(recipe)] },
      { part: 'C1.2 Play injected inputs', event: play.inputs, expect: 0 },
      { part: 'C2.1 edge count or pass rate differs', event: [t.report.count, t.report.rows.length, t.report.rate], expect: [5, 5, t.report.rows.filter(r => r.pass).length / 5] },
      { part: 'C2.2 repair rows are missing or duplicated', event: [ledger.length, ...owned], expect: [unfinished.length, ...unfinished.map(() => 1)] },
      { part: 'E1.3 edge tables differ for the same seed', event: replay.report, expect: t.report },
      { part: 'E1.4 recipe changed before approval', event: JSON.stringify(store.load(body.key)), expect: JSON.stringify(recipe) },
      { part: 'E1.5 import accepted an invalid graph or refused a valid one', event: [extraAccepted, validAccepted], expect: [false, true] },
      { part: 'U1.1 run recipe round trip differs', event: [again, JSON.stringify(back)], expect: [yaml, JSON.stringify(recipe)] },
      { part: 'U1.2 run Play injected inputs', event: play.inputs, expect: 0 },
      { part: 'U1.3 run Play receipt is missing or wrong', event: [receipt?.playId ?? null, receipt?.status ?? null], expect: [`${runId}-play`, 'done'] },
      { part: 'U1.4 returned edge table is missing or wrong', event: [t.report.count, t.report.rows.length], expect: [5, 5] },
      { part: 'U1.5 run repair rows are missing or duplicated', event: owned, expect: unfinished.map(() => 1) },
    );
    const failures = cases.filter(c => JSON.stringify(c.event) !== JSON.stringify(c.expect)).map(c => `${c.part}: expected ${JSON.stringify(c.expect)}, observed ${JSON.stringify(c.event)}`);
    if (failures.length) throw new Error(failures.join('\u2028'));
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
