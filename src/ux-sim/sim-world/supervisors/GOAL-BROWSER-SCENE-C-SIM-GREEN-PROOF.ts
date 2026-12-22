import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRecipeStore, recipeId, recipeKey } from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import { recipeToWeave, weaveToRecipe } from '../../../rtcu/recipe-weave.js';
import { playWeave } from '../../../graph-v2/play/play.js';
import { parseScreenRecordings } from '../../../graph-v2/play/screen-recording.js';
import { sessionToMotion, type BrowserSessionRecord, type SessionToMotionResult } from '../../../browser-motion/session-to-motion.js';
import type { MotionTools } from '../../../browser-motion/session-video.js';
import { syntheticMotionTools } from './browser-motion-tools.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

const ID = 'GOAL-BROWSER-SCENE-C-SIM-GREEN-PROOF';
// Synthetic recipe facts, never a deployed account or credential.
const KEY = 'scene-c-synthetic-signing-key';
type Render = (session: BrowserSessionRecord, dir: string) => SessionToMotionResult | Promise<SessionToMotionResult>;

export async function sceneC(ctx: SimWorldScenarioContext, render: Render = (session, dir) => sessionToMotion(session, dir, true, tools), tools: MotionTools = syntheticMotionTools()) {
  const recordings = parseScreenRecordings(readFileSync(new URL('../../../graph-v2/play/fixtures/weave-screen-action.screen.json', import.meta.url), 'utf8'));
  const targetApp = recordings.find(r => r.id === 'rec-browser')!.targetApp;
  const names = ['Open article', 'Read article', 'Write comment', 'Private field', 'Capture result'];
  const body = { key: recipeKey('Publish an article', targetApp), goal: 'Publish an article', target_app: targetApp,
    revision: 1, steps: names.map(name => ({ verb: 'click' as const,
      target: { layer: 'dom' as const, role: 'button', name }, expect: { title: 'Article' } })), done: { title: 'Article' } };
  const store = createRecipeStore(join(ctx.universeRoot, 'recipes'), KEY);
  store.save({ id: recipeId(body), ...body });
  const recipe = store.load(body.key)!;
  const yaml = recipeToWeave(recipe);
  const returned = weaveToRecipe(yaml, KEY);
  if (returned.sig !== recipe.sig || recipeToWeave(returned) !== yaml)
    return simWorldFailure('Recipe signature or canvas round-trip changed');

  const input = { yaml, root: ctx.universeRoot, screenRecordings: recordings, by: 'scene-c' };
  const whole = await playWeave({ ...input, playId: 'scene-c-whole' });
  if (!whole.ok || whole.play.status !== 'done') return simWorldFailure('Whole Play failed');
  const partial = await playWeave({ ...input, playId: 'scene-c-partial', from: 'step-3', recordedPlayId: whole.play.playId });
  if (!partial.ok || partial.play.status !== 'done' || partial.detail.screenInputs !== 0)
    return simWorldFailure('Partial Play failed');
  const exits = partial.play.steps.filter(s => s.type === 'node-exit').filter(s => s.node.startsWith('step-'));
  if (exits.map(s => s.node).join(',') !== 'step-3,step-4,step-5' || exits.some(s => s.outcome !== 'done'))
    return simWorldFailure('Partial execution did not run exactly the successful tail');
  const session: BrowserSessionRecord = { id: partial.play.runId, steps: exits.map(s => ({
    id: s.node!, sentence: names[Number(s.node!.slice(5)) - 1]!, secret: s.node === 'step-4',
  })) };
  const started = performance.now();
  const made = await render(session, join(ctx.universeRoot, 'motion'));
  const renderMs = performance.now() - started;
  const measured = tools.probeDuration(made.videoPath);
  ctx.recorder.event('browser.scene-c', { signatureEqual: returned.sig === recipe.sig, nodes: exits.map(s => s.node),
    shots: made.storyboard.shots.map(s => s.id), renderMs, ...measured });
  // Board criterion is independent of renderer policy: lowering policy duration cannot turn the scene green.
  if (measured.dur !== 30 || renderMs > 180_000 || made.bytes <= 0)
    return simWorldFailure('Expected a decoded 30-second video rendered within three minutes');
  if (made.storyboard.shots.map(s => s.id).join(',') !== 'step-3,step-5')
    return simWorldFailure('Storyboard lost the executed tail or retained the private step');
  // Decode both cuts: a blank/static placeholder video must not satisfy the proof.
  const frame = (seconds: number) => tools.ffmpeg(['-ss', String(seconds), '-i', made.videoPath, '-frames:v', '1', '-f', 'md5', '-']);
  const first = frame(5), last = frame(25);
  if (!first.ok || !last.ok || first.out === last.out)
    return simWorldFailure('Rendered storyboard cuts are missing or identical');
  return { ok: true as const };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID, title: 'Recipe → Weave → partial Play → redacted storyboard → 30-second MP4', run: ctx => sceneC(ctx),
}];
