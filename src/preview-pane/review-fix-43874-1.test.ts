import { test } from 'bun:test';
import { checkPreviewOrder } from '../ux-sim/sim-world/renderer/review-fix-43874-1.js';

test.each(['older-first', 'latest-first'] as const)('overlapping renderer previews: %s', async (order) => {
  await checkPreviewOrder(order);
});
