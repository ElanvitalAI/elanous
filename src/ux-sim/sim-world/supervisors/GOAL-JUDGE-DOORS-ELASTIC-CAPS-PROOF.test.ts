import { test } from 'bun:test';
import { proveCaps } from './GOAL-JUDGE-DOORS-ELASTIC-CAPS-PROOF.js';

test('judge tick signs 30 and sizes all five supply doors from live inputs', async () => {
  await proveCaps();
}, 30_000);
