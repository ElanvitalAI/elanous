import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createMotionReshootHost, reshootBrowserRecipe, type MotionReshootHost } from '../../../browser-motion/reshoot-replay.js';
import type { InProcessHandlerContext } from '../../../graph-runner/in-process-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-BROWSER-MOTION-RESHOOT-REPLAY-PROOF',
  title: 'Two approved recipe reshoots capture matching regional frames with no model fallback',
  async run(ctx) {
    // Synthetic device events at the shipped replay entry, not a second replay implementation.
    const region = { x: 0, y: 0, width: 2, height: 1 };
    const context: InProcessHandlerContext = {
      graphId: ctx.scenarioId, nodeId: ctx.scenarioId, runId: ctx.scenarioId,
      input: { recipe: 'demo' }, outputs: {},
    };
    let resets = 0, state = '', captures = 0, modelCalls = 0;
    let drift = false, missing = false, empty = false;
    const clicks: string[] = [];
    const host: MotionReshootHost & { screen(): Promise<'blocked'> } = {
      recipe: { name: 'demo', description: '', requiredStateKeys: [], questions: {}, steps: [
        { layer: 'dom', target: { 'data-el': 'open' } },
        { layer: 'dom', target: { 'data-el': 'next' } },
      ] },
      async reset() { resets++; state = ''; },
      async click(target) {
        clicks.push(target);
        if (missing) return 'missing';
        state += target;
        return 'clicked';
      },
      async capture(clip) {
        assert.deepEqual(clip, region);
        captures++;
        if (empty) return new Uint8Array();
        // Represents cropped device pixels; changing pixels must change the verdict.
        return Buffer.from(state + (drift ? captures : ''));
      },
      async screen() { modelCalls++; throw new Error('Model fallback forbidden'); },
    };
    const live = createMotionReshootHost(host, {
      async send(method, params) {
        assert.equal(method, 'Page.captureScreenshot');
        assert.deepEqual(params, { format: 'png', clip: { ...region, scale: 1 }, captureBeyondViewport: false });
        return { data: Buffer.from(await host.capture(region)).toString('base64') };
      },
    }, () => host.reset());
    const invalidRegion = { ...region, width: Number.NaN };
    assert.equal((await reshootBrowserRecipe(live, invalidRegion, context)).outcome, 'rejected');
    assert.equal((await reshootBrowserRecipe(live, region, { ...context, input: { recipe: 'unapproved' } })).outcome, 'rejected');
    assert.equal(resets, 0);
    const first = await reshootBrowserRecipe(live, region, context);
    assert.equal(first.outcome, 'done');
    assert.equal(resets, 2);
    assert.deepEqual(clicks, ['open', 'next', 'open', 'next']);
    assert.equal(captures, 4);
    const expected = ['open', 'opennext'].map(s => createHash('sha256').update(s).digest('hex'));
    assert.deepEqual(first.evidence.frameHashes, [expected, expected]);
    assert.deepEqual(first.takes[1]!.map(f => Buffer.from(f.bytes).toString()), ['open', 'opennext']);
    drift = true;
    assert.equal((await reshootBrowserRecipe(live, region, context)).outcome, 'needs-human');
    drift = false; missing = true;
    assert.equal((await reshootBrowserRecipe(live, region, context)).outcome, 'needs-human');
    missing = false; empty = true;
    assert.equal((await reshootBrowserRecipe(live, region, context)).outcome, 'needs-human');
    assert.equal(modelCalls, 0);
    const before = resets;
    host.recipe.steps = [{ layer: 'screen', target: 'open' }];
    assert.equal((await reshootBrowserRecipe(live, region, context)).outcome, 'rejected');
    assert.equal(resets, before);
    ctx.recorder.event('motion.reshoot', { frameHashes: first.evidence.frameHashes, modelCalls });
    return { ok: true };
  },
}];
