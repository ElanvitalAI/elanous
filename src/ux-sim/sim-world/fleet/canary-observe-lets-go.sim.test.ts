// The SimKit scene and these focused tests share the same walk and checks.
import { test } from 'bun:test';
import { tmpdir } from 'node:os';
import { preflightWalk, harvestWalk } from './canary-observe-lets-go-walk.js';

test.each([false, true])('after a preflight the observing canaries go to the other hosts, and one that could not start is written down and started by the next harvest (it ends at once: %p)', async quick => {
  await preflightWalk(tmpdir(), quick);
});

test('the harvest ends with the gating canary, each observing one records itself, and one that never ends is recorded late', async () => {
  await harvestWalk(tmpdir());
}, 300_000);
