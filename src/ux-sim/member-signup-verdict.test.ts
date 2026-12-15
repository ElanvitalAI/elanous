import { expect, test } from 'bun:test';
import { completedSignupReply, missingSignupSteps } from './member-signup-verdict.js';

test('a skipped destination or first turn is a missing signup step', () => {
  const missing = missingSignupSteps([{ step: 'home-status' }, { step: 'webchat-entry' }]);
  for (const step of ['brand-target', 'primary-target', 'my-elanous-target', 'webchat-target', 'start-lands', 'first-message']) {
    expect(missing).toContain(step);
  }
  expect(missing).not.toContain('home-status');
});

test('a reply requires a complete successful turn for this session', () => {
  const success = 'event: turn-end\ndata: {"sessionId":"one","text":"안녕","stopReason":"end_turn"}\n\n';
  expect(completedSignupReply(success, 'one')).toBe('안녕');
  expect(completedSignupReply(success, 'two')).toBeUndefined();
  for (const stream of [success.slice(0, -1), success.replace('end_turn', 'error'), success + success,
    success.replace('turn-end', 'text-delta'), success + 'event: error\ndata: {}\n\n', 'event: turn-end\ndata: {\n\n']) {
    expect(completedSignupReply(stream, 'one')).toBeUndefined();
  }
});
