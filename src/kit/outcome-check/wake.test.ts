import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { wakeWorld } from '../../ux-sim/sim-world/ops/readback-honor-eln-queue-and-proxy.js';

async function inWorld(run: (world: ReturnType<typeof wakeWorld>) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), 'wake-readback-'));
  const world = wakeWorld(root);
  try { await run(world); }
  finally { world.store.close(); rmSync(root, { recursive: true, force: true }); }
}

test('TC acknowledges its wake at five minutes', () => inWorld(async w => {
  const id = w.wake('TC', 0);
  w.ack('TC', id, 5);
  const result = await w.check(5);
  expect(result.met.map(r => [r.target, r.why])).toEqual([['TC', 'met at 2026-12-07T00:05:00.000Z · evidence ack']]);
  expect(result.incidents).toHaveLength(0);
}));

test('an OP post proves receipt for CLAUDE-OP', () => inWorld(async w => {
  w.wake('CLAUDE-OP', 0);
  w.post('OP', 'AUD', 1);
  const result = await w.check(5);
  expect(result.met.map(r => [r.target, r.why])).toEqual([['CLAUDE-OP', 'met at 2026-12-07T00:05:00.000Z · evidence sent-as']]);
}));

test('a queue wake with no in-window ack fails after the retry', () => inWorld(async w => {
  const id = w.wake('TC', 0);
  expect((await w.check(5)).retry).toHaveLength(1);
  w.ack('TC', id, 11);
  const result = await w.check(11);
  expect(result.met).toEqual([]);
  expect(result.failed.map(r => [r.target, r.state, r.unmeasured])).toEqual([['TC', 'failed', undefined]]);
  expect(result.incidents.map(r => r.incident?.key)).toEqual(['readback:wake:TC:msg:1']);
}));
