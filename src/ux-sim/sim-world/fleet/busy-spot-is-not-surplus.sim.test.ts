import { expect, test } from 'bun:test';
import { simWorldScenarios } from './busy-spot-is-not-surplus.js';

test('a spot at work is no surplus, and one that stayed works again', async () => {
  expect(await simWorldScenarios[0]!.run({ recorder: { event() { /* the scene names itself in an error */ } } } as never)).toEqual({ ok: true });
});
