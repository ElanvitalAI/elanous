import { expect, test } from 'bun:test';
import { runWakeScene } from './rtcu-voice-wake-word';

test.each(['wake', 'nonfinal', 'closed'] as const)('RTCU-VOICE-WAKE-WORD %s', kind => {
  expect(runWakeScene(kind)).toEqual({ ok: true });
});
