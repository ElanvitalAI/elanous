import { expect, test } from 'bun:test';
import { queuePrRebuild } from '../src/autopilot/runner.js';
import { queueReviewedPrRebuild } from '../src/cli/land-graph-cli.js';

test('land repair 55096 proof loads the rebuild and land graph modules', () => {
  expect(typeof queuePrRebuild).toBe('function');
  expect(typeof queueReviewedPrRebuild).toBe('function');
});
