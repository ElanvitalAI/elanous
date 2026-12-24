import { test, expect } from 'bun:test';
import { simWorldScenarios } from './GREEN-RTCU-VOICE-WAKE-WORD-AMBIENT.js';
test('ambient conversation stays in standby and exposes no tool calls', async () => {
  expect(await simWorldScenarios[0]!.run({ recorder: { event() {} } } as any)).toEqual({ ok: true });
});
