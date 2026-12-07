import { expect, test } from 'bun:test';
import { verifyHqReturn, type HqReturnReads } from './return-pointers.js';

const expected = { holder: 'office-hq', previous: 'temporary-hq', peers: ['hand-a', 'hand-b', 'hand-c', 'hand-d'], handSpace: 'HND' };
const returned: HqReturnReads = {
  readAuthority: () => expected.holder,
  readOwner: () => expected.holder,
  readRegistry: () => expected.peers,
  readRemoteParent: () => expected.holder,
  readHandTabs: () => [{ host: expected.peers[0]!, space: expected.handSpace, address: 'hand-a:w1/t1/p1' }],
};

test('HQ-RETURN-POINTERS verifies reread pointers and the remote hand tab', () => {
  expect(verifyHqReturn(expected, returned).ok).toBe(true);
  for (const key of Object.keys(returned) as (keyof HqReturnReads)[]) {
    const result = verifyHqReturn(expected, { ...returned, [key]: () => { throw new Error('injected read failure'); } });
    expect(result.ok).toBe(false);
    expect(result.lines.join('\n')).toContain('unavailable');
  }
  const stale = verifyHqReturn(expected, { ...returned, readRemoteParent: () => expected.previous });
  expect(stale.ok).toBe(false);
  expect(stale.lines.join('\n')).toContain(expected.previous);
  expect(verifyHqReturn(expected, { ...returned, readHandTabs: () => [] }).ok).toBe(false);
  expect(verifyHqReturn(expected, { ...returned, readRegistry: () => [] }).ok).toBe(false);
});

test('a write failure records the stale pointer on readback and never passes', async () => {
  const { applyHqReturn } = await import('./return-pointers.js');
  const reads = { ...returned, readRemoteParent: () => expected.previous };
  const failed = await applyHqReturn(expected, async () => reads, async () => { throw new Error('injected write failure'); });
  expect(failed.ok).toBe(false);
  expect(failed.lines).toContain(`taskAgent.parentHost[0]="${expected.previous}" (mismatch)`);
  expect((await applyHqReturn(expected, async () => returned, async () => { throw new Error('late write error'); })).ok).toBe(false);
});
