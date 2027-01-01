// Partial evidence: the real tool dispatch gives the brain the device outcome; it does not measure model replies.
import assert from 'node:assert/strict';
import { withFeatureControl } from '../../../boot/daemon-tools/feature-control.js';
import type { DaemonToolSurface } from '../../../boot/daemon-tools/types.js';
import type { SimWorldScenario } from '../types.js';

const scene: SimWorldScenario = {
  id: 'CHAT-SAYS-WHAT-THE-TOOL-SAID',
  title: 'Desktop chat receives the actual open and close outcome',
  async run(ctx) {
    let opened = false;
    let fail = false;
    const surface = { specs: [], dispatch: async () => null } as unknown as DaemonToolSurface;
    const tool = await withFeatureControl(surface, async () => false, {
      present: () => true,
      send: async (request) => {
        if (request.verb === 'list') return { ok: true, features: [{ id: 'weave', label: 'Weave canvas', verbs: ['open', 'close'] }] };
        if (fail) return { ok: false, code: 'failed', message: 'Device unavailable' };
        opened = request.verb === 'open';
        return { ok: true, feature: 'weave', label: 'Weave canvas', ...(opened ? {} : { closed: 1 }), open: opened ? [{ feature: 'weave', label: 'Weave canvas' }] : [] };
      },
    });
    // source: 내부 문서 `SIMKIT`; the cell requests 20 operations.
    for (let i = 0; i < 20; i++) {
      const verb = i % 2 === 0 ? 'open' : 'close';
      const result = await tool.dispatch('feature_control', { verb, feature: 'weave' }, { signal: new AbortController().signal } as never) as Record<string, unknown>;
      assert.equal(result.ok, true);
      assert.equal(result.happened, verb === 'open' ? '«Weave canvas» is open now. Tell the person this, in their language.' : '«Weave canvas» is closed now. It is not open any more. Tell the person this, in their language.');
      assert.deepEqual(result.open, verb === 'open' ? [{ feature: 'weave', label: 'Weave canvas' }] : []);
      if (verb === 'close') assert.equal(result.closed, 1);
    }
    const incompleteTool = await withFeatureControl(surface, async () => false, {
      present: () => true,
      send: async (request) => request.verb === 'list'
        ? { ok: true, features: [{ id: 'weave', label: 'Weave canvas', verbs: ['open', 'close'] }] }
        : { ok: true, feature: 'weave', label: 'Weave canvas' },
    });
    const incomplete = await incompleteTool.dispatch('feature_control', { verb: 'close', feature: 'weave' }, { signal: new AbortController().signal } as never) as Record<string, unknown>;
    assert.deepEqual(incomplete, { ok: false, code: 'failed', message: 'The device did not provide enough information to confirm what happened. Check its current state before saying the action succeeded.' });
    const brokenTool = await withFeatureControl(surface, async () => false, {
      present: () => true,
      send: async (request) => request.verb === 'list'
        ? { ok: true, features: [{ id: 'weave', label: 'Weave canvas', verbs: ['close'] }] }
        : { ok: true, feature: 'weave', label: 'Weave canvas', closed: 1, open: [null] },
    });
    const broken = await brokenTool.dispatch('feature_control', { verb: 'close', feature: 'weave' }, { signal: new AbortController().signal } as never);
    assert.deepEqual(broken, { ok: false, code: 'failed', message: 'The device did not provide enough information to confirm what happened. Check its current state before saying the action succeeded.' });
    fail = true;
    const failed = await tool.dispatch('feature_control', { verb: 'close', feature: 'weave' }, { signal: new AbortController().signal } as never) as Record<string, unknown>;
    assert.deepEqual(failed, { ok: false, code: 'failed', message: 'Device unavailable' });
    ctx.recorder.event('feature-control.tool-outcomes', { operations: 20, failedDevice: 'preserved', modelReplies: 'not measured' });
    return { ok: true };
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [scene, { ...scene, id: 'CHAT-SAYS-WHAT-THE-TOOL-SAID-C1' }, { ...scene, id: 'CHAT-SAYS-WHAT-THE-TOOL-SAID-C2' }];
