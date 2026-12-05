// ELN-TUI-TYPING-LATENCY — reload pacing policy: values from the shipped YAML, fail-open parse, END-based wait.
import { expect, test } from 'bun:test';
import { loadTuiTypingLatencyPolicy, parseTuiTypingLatencyPolicy, reloadWaitMs } from './typing-latency-policy.js';

test('the shipped YAML gives a 500 ms minimum gap, 2× cost and a 3 s snapshot defer', () => {
  const policy = loadTuiTypingLatencyPolicy();
  // 출처: #42852 — the values shipped in graphs/policies/tui-typing-latency.yaml
  expect(policy.messageBlockReload).toEqual({ minGapMs: 500, costMultiplier: 2 });
  expect(policy.displaySnapshot.settleDeferMs).toBe(3000);
});

test('a missing file or malformed values fall back to the defaults', () => {
  expect(loadTuiTypingLatencyPolicy('/nonexistent/tui-typing-latency.yaml').messageBlockReload.minGapMs).toBe(500);
  // 출처: #42852 — malformed values fall back to the shipped defaults
  expect(parseTuiTypingLatencyPolicy({ message_block_reload: { min_gap_ms: 'x', cost_multiplier: -1 } }).messageBlockReload)
    .toEqual({ minGapMs: 500, costMultiplier: 2 }); // 출처: #42852 — shipped defaults
});

test('the wait counts from the previous reload END and grows with its cost', () => {
  const policy = parseTuiTypingLatencyPolicy({});
  // first reload ever: no wait (still deferred through a timer by the caller)
  expect(reloadWaitMs(policy, 1000, -Infinity, 0)).toBe(0);
  // cheap reload ended 100 ms ago → 400 ms more
  expect(reloadWaitMs(policy, 1100, 1000, 20)).toBe(400);
  // a 400 ms reload ended 100 ms ago → 2 × 400 − 100 = 700 ms more
  expect(reloadWaitMs(policy, 1100, 1000, 400)).toBe(700);
  // long past the gap → 0
  expect(reloadWaitMs(policy, 5000, 1000, 400)).toBe(0);
});
