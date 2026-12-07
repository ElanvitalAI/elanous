import { expect, test } from 'bun:test';
import { trainIdentityPorts } from './land-train-cli.js';

test('serve identity ports use the train checkout and propagate unreadable results', () => {
  const calls: unknown[][] = [];
  const ports = trainIdentityPorts({
    liveReviewSettled: (stateRoot, repo) => {
      calls.push(['review', stateRoot, repo]);
      return (_pr, head) => head === 'unreadable' ? null : head === 'settled';
    },
    liveSameReceiptIdentity: repo => {
      calls.push(['identity', repo]);
      return (_pr, oldHead, newHead) => oldHead === 'old' && newHead === 'same';
    },
  }, { stateRoot: '/state', repo: '/train-checkout' });
  expect(calls).toEqual([['review', '/state', '/train-checkout'], ['identity', '/train-checkout']]);
  expect(ports.reviewSettled(1, 'settled')).toBe(true);
  expect(ports.reviewSettled(1, 'unreadable')).toBeNull();
  expect(ports.sameIdentity(1, 'old', 'same')).toBe(true);
  expect(ports.sameIdentity(1, 'old', 'unknown')).toBe(false);
});
