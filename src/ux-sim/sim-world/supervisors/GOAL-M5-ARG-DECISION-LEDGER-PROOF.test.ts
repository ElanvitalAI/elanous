import { expect, test } from 'bun:test';
import { runDecisionLedgerScene } from './GOAL-M5-ARG-DECISION-LEDGER-PROOF.js';

for (const seed of [1, 2]) test(`adjustment decision ledger seed=${seed}`, async () => {
  expect(await runDecisionLedgerScene(seed)).toEqual({ ok: true });
});
