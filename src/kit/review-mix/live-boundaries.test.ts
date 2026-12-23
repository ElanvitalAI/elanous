import { expect, test } from 'bun:test';
import * as live from './live.js';

import * as claude from './claude-fuel.js';
import * as gemini from './gemini-availability.js';
import * as failures from './live-failures.js';
import * as sticky from './live-sticky.js';

test('the live review API exposes separately owned Claude fuel and Gemini availability', () => {
  expect(live.liveClaudeAccounts).toBe(claude.liveClaudeAccounts);
  expect(live.probeClaudeFuel).toBe(claude.probeClaudeFuel);
  expect(live.liveGeminiBlocked).toBe(gemini.liveGeminiBlocked);
  expect(live.recordReviewerFailure).toBe(gemini.recordReviewerFailure);
});

test('the live API preserves failure and sticky exports across module boundaries', () => {
  expect(live.liveReviewFailureBlocks).toBe(failures.liveReviewFailureBlocks);
  expect(live.prHeadRetrySpent).toBe(failures.prHeadRetrySpent);
  expect(live.livePrHeadRetrySpent).toBe(failures.livePrHeadRetrySpent);
  expect(live.matchesNonReviewerReason).toBe(failures.matchesNonReviewerReason);
  expect(live.liveStickyReview).toBe(sticky.liveStickyReview);
  expect(live.liveStickyReassignmentState).toBe(sticky.liveStickyReassignmentState);
  expect(live.reconcileStickyReassignment).toBe(sticky.reconcileStickyReassignment);
  expect(live.recordStickyReassignment).toBe(sticky.recordStickyReassignment);
});
