import { test, expect } from 'bun:test';
import { classifyLandExit } from './land-graph.js';
import { landHeld } from './train/live.js';

test('stale guard crash is infrastructure, not a head refusal', () => {
  const text = "error: Cannot find module './missing'\nSTOP stale-base-revert rc=1";
  expect(classifyLandExit(11, text)).toBe('gh-error');
  expect(landHeld(text, 11)).toBe(true);
});

test('a real stale-base verdict remains a refusal', () => {
  const text = 'REFUSE stale-base-revert: landing would remove recent main content\nSTOP stale-base-revert rc=1';
  expect(classifyLandExit(11, text)).toBe('stale-base-revert');
  expect(landHeld(text, 11)).toBe(false);
});

test('new guard infrastructure marker remains transient', () => {
  const text = "error: Cannot find module './missing'\nHOLD stale-base-revert infra rc=1";
  expect(classifyLandExit(3, text)).toBe('gh-error');
  expect(landHeld(text, 3)).toBe(true);
});
