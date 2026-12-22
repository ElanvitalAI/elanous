import { createHash } from 'node:crypto';
import type { CdpTransport } from '../browser-cdp/client.js';
import { recordRecipeStep, type RecipeStep } from '../decide/recipe.js';
import { createBrowserRecipeProvider, type BrowserRecipeHost } from '../graph-runner/capability-providers/browser-recipe.js';
import type { InProcessHandlerContext } from '../graph-runner/in-process-registry.js';

export interface FrameRegion { x: number; y: number; width: number; height: number }
export interface MotionReshootHost extends Pick<BrowserRecipeHost, 'recipe' | 'click'> {
  /** Restore the approved demo fixture and wait until it is ready before each take. */
  reset(signal?: AbortSignal): Promise<void>;
  /** Return encoded image bytes of exactly this region after the controller click completes. */
  capture(region: Readonly<FrameRegion>, signal?: AbortSignal): Promise<Uint8Array>;
}
export interface ReshootFrame { step: number; hash: string; bytes: Uint8Array }

const busy = new WeakSet<MotionReshootHost>();

/** Scripted web shots use the same approved recipe controller as browser runs.
 * No screen/model fallback: a changed page needs a human to repair the recipe.
 * Only the caller-approved, non-secret region may be passed to capture.
 */
export async function reshootBrowserRecipe(
  host: MotionReshootHost, region: FrameRegion, context: InProcessHandlerContext,
) {
  const takes: ReshootFrame[][] = [];
  const clip = Object.freeze({ ...region });
  const finish = (outcome: 'done' | 'needs-human' | 'rejected', reason: string) => ({
    outcome, reason, region: clip, takes,
    evidence: { recipe: host.recipe.name, region: clip, frameHashes: takes.map(t => t.map(f => f.hash)), reason },
  });
  if (busy.has(host)) return finish('rejected', 'Recording already in progress');
  if (![clip.x, clip.y, clip.width, clip.height].every(Number.isSafeInteger) || clip.x < 0 || clip.y < 0 || clip.width <= 0 || clip.height <= 0)
    return finish('rejected', 'A valid capture region is required');
  const request = context.nodeInput ?? context.input;
  if (!request || typeof request !== 'object' || Array.isArray(request) ||
      Object.keys(request).length !== 1 || !('recipe' in request) || request.recipe !== host.recipe.name)
    return finish('rejected', 'Approved recipe required');
  let steps: RecipeStep[] | undefined = undefined;
  try { steps = host.recipe.steps?.map(recordRecipeStep); }
  catch { return finish('rejected', 'Invalid recipe'); }
  if (!steps?.length || steps.some(step => step.layer !== 'dom'))
    return finish('rejected', 'Recording requires a non-empty DOM recipe');
  // Snapshot the recipe so host/page events cannot alter the second take.
  const recipe = { ...host.recipe, steps };
  busy.add(host);
  try {
    for (const take of [0, 1]) {
      context.signal?.throwIfAborted();
      await host.reset(context.signal);
      const frames: ReshootFrame[] = [];
      takes.push(frames);
      const replay = createBrowserRecipeProvider({
        recipe,
        async click(target) {
          const result = await host.click(target);
          if (result === 'clicked') {
            context.signal?.throwIfAborted();
            const bytes = new Uint8Array(await host.capture(clip, context.signal));
            if (!bytes.length) throw new Error('Empty frame');
            frames.push({ step: frames.length, hash: createHash('sha256').update(bytes).digest('hex'), bytes });
          }
          return result;
        },
        async screen() { return 'blocked'; },
      });
      const result = await replay(context);
      if (result.outcome !== 'done' || frames.length !== steps.length)
        return finish('needs-human', `Take ${take + 1} stopped; restore the scene or repair the recipe`);
    }
    const changed = takes[0]!.findIndex((frame, i) => frame.hash !== takes[1]![i]!.hash);
    if (changed !== -1) return finish('needs-human', `Frame ${changed + 1} changed; restore the scene before reshooting`);
    return finish('done', 'Two takes match in the approved region');
  } catch {
    return finish('needs-human', context.signal?.aborted ? 'Recording cancelled' : 'Recording failed; check capture and scene readiness');
  } finally { busy.delete(host); }
}

/** Bind the existing browser controller to real CDP region captures. The reset
 * callback owns fixture restoration/readiness; no navigation or credentials are inferred.
 */
export function createMotionReshootHost(
  controller: Pick<BrowserRecipeHost, 'recipe' | 'click'>,
  cdp: Pick<CdpTransport, 'send'>,
  reset: MotionReshootHost['reset'],
): MotionReshootHost {
  return {
    recipe: controller.recipe,
    click: target => controller.click(target),
    reset,
    async capture(region, signal) {
      signal?.throwIfAborted();
      const result = await cdp.send('Page.captureScreenshot', {
        format: 'png', clip: { ...region, scale: 1 }, captureBeyondViewport: false,
      }) as { data?: string };
      signal?.throwIfAborted();
      if (typeof result?.data !== 'string' || !result.data.length) throw new Error('Missing screenshot');
      return Buffer.from(result.data, 'base64');
    },
  };
}
