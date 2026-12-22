import { test } from 'bun:test';
import { tmpdir } from 'node:os';
import { cases, renewalHumanCardScene } from './GOAL-CRED-RENEW-FAIL-HUMAN-CARD-PROOF.js';

for (const mode of cases) test(`renewal human card: ${mode}`, async () => {
  await renewalHumanCardScene(tmpdir(), mode);
});
