import { expect, test } from 'bun:test';
import { liveRealWork } from './machine-prepare.js';

test('missing relay brain does not pass think', async () => {
  let calls = 0;
  const unused = 0; // The missing brain returns before any SSH call.
  const work = liveRealWork({ hqRepo: () => '', repoDir: '', brain: () => null, timeoutMs: unused,
    ssh: async () => { calls++; return { status: 0, stdout: '', stderr: '', startMs: 0, endMs: 0 }; } });
  expect(await work.think('fresh')).toBe('no brain answered: HQ has no configured relay brain');
  expect(calls).toBe(0);
});
