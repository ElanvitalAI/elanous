// Partial evidence: a failed handoff cannot be marked parked.
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { run } from './SPOT-RECLAIM-SIGNAL-MOVES-WORK-NOW.js';
import { loadSpotCheckpointPolicy, spotCheckpointPolicyPath, startCapsuleCheckpointer } from '../../../worker/spot-checkpoint.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-WATCHER-REPORTS-ENDINGS',
  title: 'A failed handoff never parks a server',
  async run(ctx) {
    const got = await run(join(ctx.universeRoot, 'failed-handoff'), { parks: 'now', tool: true });
    const want = { outcome: 'some-stay', why: 'Work has not been saved on HQ for every body', placed: [], waiting: [], stay: ['WORK-CELL'] };
    if (JSON.stringify(got.parked) !== JSON.stringify(want) || got.to.length !== 0)
      return { ok: false as const, reason: 'failed handoff must remain draining with a reason', diff: JSON.stringify(got) };
    const callbacks: Array<() => void> = [], calls: string[] = [];
    const policy = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(process.cwd())).capsule;
    const loop = startCapsuleCheckpointer({ policy, timers: { every: (_ms, fn) => { callbacks.push(fn); return () => {}; } },
      poll: async () => ({ action: 'terminate', time: '2026-12-27T00:00:30Z' }), emit: () => {},
      onNotice: () => { calls.push('stop'); },
      snapshot: () => { calls.push('snapshot'); return { ref: 'ref', head: 'head', line: 'saved' }; } });
    callbacks[1]!(); await Promise.resolve(); await Promise.resolve(); loop.stop();
    return calls.join(',') === 'stop,snapshot'
      ? { ok: true as const }
      : { ok: false as const, reason: 'reclaim must start stopping before checkpoint', diff: JSON.stringify(calls) };
  },
}];
