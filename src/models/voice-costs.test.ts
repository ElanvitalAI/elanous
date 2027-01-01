import { expect, test } from 'bun:test';
import { costForStt } from './voice-costs.js';

test('prices one minute of live voice', () => {
  expect(costForStt({ providerId: 'gpt-live-1.2', durationMs: 60_000 })).toBe(0.05);
});
