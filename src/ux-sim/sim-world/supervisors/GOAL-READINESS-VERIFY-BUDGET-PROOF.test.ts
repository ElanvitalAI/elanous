import { expect, test } from 'bun:test';
import { redOf, SCENES } from './GOAL-READINESS-VERIFY-BUDGET-PROOF.js';
for (const scene of SCENES) test(`readiness verify budget: ${scene}`, () => expect(redOf(scene)).toBeNull(), 60_000);
