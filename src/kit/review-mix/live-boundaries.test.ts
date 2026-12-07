import { expect, test } from 'bun:test';
import * as live from './live.js';

import * as claude from './claude-fuel.js';
import * as gemini from './gemini-availability.js';

test('the live review API exposes separately owned Claude fuel and Gemini availability', () => {
  expect(live.liveClaudeAccounts).toBe(claude.liveClaudeAccounts);
  expect(live.probeClaudeFuel).toBe(claude.probeClaudeFuel);
  expect(live.liveGeminiBlocked).toBe(gemini.liveGeminiBlocked);
  expect(live.recordReviewerFailure).toBe(gemini.recordReviewerFailure);
});
