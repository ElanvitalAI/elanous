import { join } from 'node:path';
import { playWeave } from '../../../graph-v2/play/play.js';
import { readWeavePack } from '../../simkit/weave-pack.js';
import type { SimWorldDeviceDef, SimWorldScenario } from '../types.js';

const graph: SimWorldDeviceDef<() => ReturnType<typeof playWeave>> = {
  id: 'graph',
  title: 'Weave Play with simulated graph boundaries',
  create: ({ universeRoot }) => {
    const file = process.env.ELANOUS_SIMKIT_PACK_FILE || join(import.meta.dir, '../../worlds/packs/graph/weave-play-set.yaml');
    const input = readWeavePack(file);
    return () => playWeave({ ...input, root: universeRoot, universe: 'sim' });
  },
};
export const simWorldDevices = [graph];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-PLAY-SET',
  title: 'Replay the assumption set bundled with a market graph',
  devices: ['graph'],
  async run(ctx) {
    const result = await ctx.device<() => ReturnType<typeof playWeave>>('graph')();
    if (!result.ok) return { ok: false, reason: 'Play refused', diff: result.error };
    const { graphId, set, status, outputs, costUsd, llmCalls } = result.play;
    ctx.recorder.event('weave.play', { graphId, set, status, outputs });
    ctx.recorder.event('simkit.metric', { calls: result.detail.calls.length, outputs: outputs.length, costUsd, live: llmCalls.live });
    return status === 'done' && costUsd === 0 && llmCalls.live === 0
      ? { ok: true } : { ok: false, reason: 'Replay failed', diff: JSON.stringify({ status, costUsd, llmCalls }) };
  },
}];
