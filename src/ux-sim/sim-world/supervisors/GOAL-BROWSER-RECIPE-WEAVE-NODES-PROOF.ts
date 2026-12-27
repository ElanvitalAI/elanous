// BROWSER-RECIPE-WEAVE-NODES — 레시피 단계 = 위브 노드(열기·읽기·입력·캡처·넘김) · ▶ Play 재생·부분 실행.
//
// S: recipeToWeave/weaveToRecipe/temperRecipe(COEVO-WEAVE-RECIPE-GRAPH) exist and pass unit tests, but nothing ever
//    proved them on a real five-step browser recipe: no scene showed the recipe graph Play green, a partial Play
//    (stop before the last step), and the signature refusing an edited node.
// C: Play is sim only (recorded brains · 0 input); the scene has the full real stack — the signed recipe store, the
//    weave export, the Play door, the partial Play door, the edge shaker and the recipe ledger.
// Q: do five recipe steps become five chained computer-use.run@1 nodes that ▶ Play green, pause part-way, and refuse an edit?
// A: a signed five-step browser recipe (열기 address bar → 읽기 article → 입력 comment → 캡처 capture → 넘김 next) exports to
//    a weave graph whose ▶ Play is green with every step visited and no screen input; stopBefore pauses at the last
//    node and continues to done; temperRecipe writes one repair row per failed edge scenario; and weaveToRecipe
//    refuses a node edited after export.
// 세 얼굴: 관측 = the Play result (status · visits) ⊕ the partial Play ⊕ the repair ledger / 판단 근거 = the signature over
//          the recipe's own facts and the edge invariants / 수복과 인계 = repair rows naming step·axis·playId under the run id.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRecipeStore, recipeId, recipeKey } from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import { RECIPE_REPAIRS_FILE, recipeToWeave, temperRecipe, weaveToRecipe } from '../../../rtcu/recipe-weave.js';
import { playWeave, readPlay } from '../../../graph-v2/play/play.js';
import { parseScreenRecordings } from '../../../graph-v2/play/screen-recording.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const FIX = join(import.meta.dir, '../../../graph-v2/play/fixtures');
const KEY = 'sim-signing-key-0123456789abcdef';
const RUN_ID = 'browser-recipe-weave-nodes';

/** A signed five-step browser recipe: 열기·읽기·입력·캡처·넘김. */
function browserRecipe() {
  const steps = [
    { verb: 'click' as const, target: { layer: 'dom' as const, role: 'textbox', name: 'Address bar' }, expect: { title: 'Article' } },        // 열기
    { verb: 'click' as const, target: { layer: 'dom' as const, role: 'article', name: 'Body' }, expect: { title: 'Article' } },               // 읽기
    { verb: 'type' as const, target: { layer: 'dom' as const, role: 'textbox', name: 'Comment' }, text: 'Good read', expect: { title: 'Article' } }, // 입력
    { verb: 'click' as const, target: { layer: 'ax' as const, role: 'button', name: 'Capture' }, expect: { title: 'Saved' } },                // 캡처
    { verb: 'click' as const, target: { layer: 'ax' as const, role: 'button', name: 'Next' }, expect: { title: 'Inbox' } },                   // 넘김
  ];
  const body = { key: recipeKey('Read and pass on the article', 'FixtureBrowser'), goal: 'Read and pass on the article',
    target_app: 'FixtureBrowser', revision: 1, steps, done: { title: 'Passed on' } };
  const store = createRecipeStore(ctx0Dir(), KEY);
  store.save({ id: recipeId(body), ...body });
  return store.load(body.key)!;
}

// The recipe store lives in the scene's own universe dir — set once run() begins.
let storeDir = '';
function ctx0Dir(): string { return storeDir; }

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-BROWSER-RECIPE-WEAVE-NODES-PROOF',
  title: 'A five-step browser recipe becomes five weave nodes that ▶ Play green, pause part-way and refuse edits',
  async run(ctx) {
    storeDir = join(ctx.universeRoot, 'recipes');
    const recipe = browserRecipe();
    const yaml = recipeToWeave(recipe);

    // 1) five steps = five chained computer-use.run@1 nodes, the entry carrying the signed recipe.
    if ((yaml.match(/type: computer-use/g) ?? []).length !== 5 || !yaml.includes('requires: computer-use.run@1'))
      return simWorldFailure('The five recipe steps are not five computer-use.run@1 nodes');

    // 2) the recipe comes back unchanged and an edited node is refused.
    if (JSON.stringify(weaveToRecipe(yaml, KEY)) !== JSON.stringify(recipe))
      return simWorldFailure('The exported subgraph does not round-trip to the same recipe');
    let refused = false;
    try { weaveToRecipe(yaml.replace('text: Good read', 'text: Best read'), KEY); } catch { refused = true; }
    if (!refused) return simWorldFailure('An edited node was accepted as the recipe');

    // 3) ▶ Play the whole recipe graph — green, every step visited, no screen input injected.
    const screenRecordings = parseScreenRecordings(readFileSync(join(FIX, 'weave-screen-action.screen.json'), 'utf8'));
    const playId = `${RUN_ID}-play`;
    const whole = await playWeave({ yaml, root: ctx.universeRoot, screenRecordings, by: 'recipe-weave', playId });
    if (!whole.ok || whole.play.status !== 'done')
      return simWorldFailure(`The whole recipe Play is not done: ${whole.ok ? whole.play.status : whole.error}`);
    ctx.recorder.event('weave.recipe.play', { status: whole.play.status, steps: whole.play.steps });
    const visits = Object.keys(whole.detail.visits).filter(v => v.startsWith('step-'));
    if (visits.length !== 5 || whole.detail.screenInputs !== 0)
      return simWorldFailure(`The Play did not visit all five step nodes with zero inputs: ${visits.join('/')}`);
    // U1: observe the real screen capability boundary, not keys from the visits map.
    const allWholeCalls = whole.detail.calls.map(c => `${c.nodeId}:${c.key}:${c.answer}:${c.ok}`);
    const expectedWholeCalls = ['step-1:computer-use.run@1:replay:true', 'step-2:computer-use.run@1:replay:true',
      'step-3:computer-use.run@1:replay:true', 'step-4:computer-use.run@1:replay:true', 'step-5:computer-use.run@1:replay:true'];
    if (JSON.stringify(allWholeCalls) !== JSON.stringify(expectedWholeCalls))
      return simWorldFailure(`The whole Play capability order is wrong: expected ${JSON.stringify(expectedWholeCalls)}, observed ${JSON.stringify(allWholeCalls)}`);
    if (readPlay(ctx.universeRoot, playId)?.status !== 'done')
      return simWorldFailure('The green Play is not readable back under its play id');
    // U1's execution order at the actual Play capability boundary; recordings are previews, not live browser actions.
    const wholeCalls = whole.detail.calls.filter(c => c.key === 'computer-use.run@1');
    if (JSON.stringify(wholeCalls.map(c => [c.nodeId, c.answer, c.ok])) !== JSON.stringify([
      ['step-1', 'replay', true], ['step-2', 'replay', true], ['step-3', 'replay', true],
      ['step-4', 'replay', true], ['step-5', 'replay', true],
    ])) return simWorldFailure(`U1 ordered Play capability calls: ${JSON.stringify(wholeCalls)}`);

    // E1: start inside the graph, reusing the recorded prefix without executing it, and stop before step-5.
    const interval = await playWeave({ yaml, root: ctx.universeRoot, screenRecordings, by: 'recipe-weave',
      playId: `${RUN_ID}-interval`, from: 'step-2', recordedPlayId: playId, stopBefore: 'step-5' });
    if (!interval.ok || interval.play.status !== 'paused' || interval.play.pausedAt !== 'step-5')
      return simWorldFailure(`E1 interval did not pause before step-5: ${interval.ok ? `${interval.play.status}@${interval.play.pausedAt}` : interval.error}`);
    const intervalCalls = interval.detail.calls.filter(c => c.key === 'computer-use.run@1');
    if (JSON.stringify(intervalCalls.map(c => [c.nodeId, c.answer, c.ok])) !== JSON.stringify([
      ['step-2', 'replay', true], ['step-3', 'replay', true], ['step-4', 'replay', true],
    ])) return simWorldFailure(`E1 ordered interval capability calls: ${JSON.stringify(intervalCalls)}`);

    // 4) 부분 실행 — stop before the last step (넘김), then continue to done.
    const partialId = `${RUN_ID}-partial`;
    const partial = await playWeave({ yaml, root: ctx.universeRoot, screenRecordings, by: 'recipe-weave', playId: partialId, stopBefore: 'step-5' });
    if (!partial.ok || partial.play.status !== 'paused' || partial.play.pausedAt !== 'step-5')
      return simWorldFailure(`The partial Play is not paused before step-5: ${partial.ok ? `${partial.play.status}@${partial.play.pausedAt}` : partial.error}`);
    const resumed = await playWeave({ yaml, root: ctx.universeRoot, screenRecordings, by: 'recipe-weave', playId: `${RUN_ID}-resume`, continuePlayId: partialId });
    if (!resumed.ok || resumed.play.status !== 'done')
      return simWorldFailure(`The continued partial Play is not done: ${resumed.ok ? resumed.play.status : resumed.error}`);

    // E1: start inside the graph, execute only steps 2–3, and stop before step 4.
    const slice = await playWeave({ yaml, root: ctx.universeRoot, screenRecordings, by: 'recipe-weave',
      playId: `${RUN_ID}-slice`, from: 'step-2', stopBefore: 'step-4', recordedPlayId: playId });
    if (!slice.ok)
      return simWorldFailure(`The selected partial Play did not start: expected paused at step-4, observed ${slice.error}`);
    if (slice.play.status !== 'paused' || slice.play.pausedAt !== 'step-4')
      return simWorldFailure(`The selected partial Play stopped incorrectly: expected paused at step-4, observed ${slice.play.status}@${slice.play.pausedAt}`);
    const sliceCalls = slice.detail.calls.map(c => `${c.nodeId}:${c.key}:${c.answer}:${c.ok}`);
    const expectedSliceCalls = ['step-2:computer-use.run@1:replay:true', 'step-3:computer-use.run@1:replay:true'];
    if (JSON.stringify(sliceCalls) !== JSON.stringify(expectedSliceCalls))
      return simWorldFailure(`The selected partial Play executed the wrong interval: expected ${JSON.stringify(expectedSliceCalls)}, observed ${JSON.stringify(sliceCalls)}`);

    // 5) temper — edge scenarios shake the recipe and every failed row lands in the recipe ledger under the run id.
    const temper = await temperRecipe({ recipe, root: ctx.universeRoot, storeDir, runId: RUN_ID, screenRecordings, count: 4, seed: ctx.seed });
    const ledgerText = readFileSync(join(storeDir, RECIPE_REPAIRS_FILE), 'utf8').trim();
    const rows = ledgerText ? ledgerText.split('\n').map(l => JSON.parse(l)) : [];
    for (const row of rows)
      if (row.runId !== RUN_ID || row.recipeId !== recipe.id || !row.playId || !row.suggestion)
        return simWorldFailure(`A repair row is not attributable to this recipe and run: ${JSON.stringify(row)}`);
    ctx.recorder.event('weave.recipe.temper', { count: temper.report.count, rate: temper.recipeRate, repairs: rows.length });
    if (!rows.length || temper.report.count !== 4)
      return simWorldFailure('The shaker produced no repair rows or ran a wrong scenario count');

    return { ok: true };
  },
}];
