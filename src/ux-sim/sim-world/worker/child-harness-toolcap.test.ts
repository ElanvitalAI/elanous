import { expect, test } from 'bun:test';
import { replayChildHarnessToolCap } from './child-harness-toolcap.js';

test('graph implementation continues after the first tool budget is spent', async () => {
  expect(await replayChildHarnessToolCap()).toEqual({ ok: true });
});
