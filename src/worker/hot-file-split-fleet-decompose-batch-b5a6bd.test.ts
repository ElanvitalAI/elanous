import { expect, test } from 'bun:test';
import * as routing from './fleet-decompose-batch.js';

test('decomposition routing does not own CLI summary formatting', () => {
  expect(routing).not.toHaveProperty('fleetBatchCliSummary');
});
