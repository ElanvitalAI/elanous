import { describe, expect, test } from 'bun:test';
import { watchDeadline } from './watch.js';
import { pageCanSayStillHere } from '../../apps/pwa/src/lib/live-eyes/still-here.js';

const second = 1000; // not-policy: milliseconds per second for the fixture
const base = { now: 0, lastBeat: 0, startedAt: 0, lastWord: 0, watched: true, pageGoneS: 10, watchMustOpenS: 8, quietEndS: 90 }; // not-policy: fixture limits

describe('live talk deadlines', () => {
  test('ends for quiet even when the page is present', () => {
    expect(watchDeadline({ ...base, now: 90 * second, lastBeat: 90 * second })).toBe('quiet'); // not-policy: fixture quiet limit
  });
  test('ends at the page deadline', () => {
    expect(watchDeadline({ ...base, now: 10 * second })).toBe('page-gone'); // not-policy: fixture page limit
  });
  test('ends if the service watch never opened', () => {
    expect(watchDeadline({ ...base, now: 8 * second, watched: false })).toBe('not-watched'); // not-policy: fixture watch limit
  });
  test('hidden pages do not send a sign of life', () => {
    expect(pageCanSayStillHere({ visibilityState: 'hidden' })).toBe(false);
    expect(pageCanSayStillHere({ visibilityState: 'visible' })).toBe(true);
  });
});
