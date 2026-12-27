import { expect, test } from 'bun:test';
import { loadSpotCheckpointPolicy, spotCheckpointPolicyPath, startCapsuleCheckpointer } from './spot-checkpoint.js';

test('a reclaim starts stopping before a slow checkpoint and does not stop twice on retry', async () => {
  const ticks: Array<() => void> = [], calls: string[] = [];
  const policy = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(process.cwd())).capsule;
  let count = 0;
  const loop = startCapsuleCheckpointer({ policy, timers: { every: (_ms, fn) => { ticks.push(fn); return () => {}; } },
    poll: async () => ({ action: 'terminate', time: '2026-12-27T00:00:30Z' }), emit: () => {},
    onNotice: () => { calls.push('stop'); },
    snapshot: () => { calls.push('snapshot'); return ++count === 1 ? { ref: null, head: null, line: 'checkpoint failed' } : { ref: 'ref', head: 'head', line: 'saved' }; } });
  ticks[1]!(); await Promise.resolve(); await Promise.resolve();
  ticks[1]!(); await Promise.resolve(); await Promise.resolve();
  ticks[1]!(); await Promise.resolve();
  expect(calls).toEqual(['stop', 'snapshot', 'snapshot']);
  loop.stop();
});
