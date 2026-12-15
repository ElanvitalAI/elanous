import { expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import { replayDeadChildren } from '../../ux-sim/sim-world/supervisors/dsp-requeue-dead-harness-child.js';

test('DSP claims a stale hint in the same tick as twelve stalled harness children', async () => {
  const r = await replayDeadChildren(tmpdir());
  expect({ acted: r.first, claims: r.firstClaims }).toMatchObject({
    acted: expect.arrayContaining(['claim-for:A@HAND-A']), claims: ['HAND-A'],
  });
  expect(r.first.some(a => a.startsWith('requeue-stalled-hand:'))).toBe(false);
  expect(r.once).toBe(true);
  expect(r.second.some(a => a.startsWith('requeue-stalled-hand:') && a.endsWith('@HAND-LIVE'))).toBe(true);
});
