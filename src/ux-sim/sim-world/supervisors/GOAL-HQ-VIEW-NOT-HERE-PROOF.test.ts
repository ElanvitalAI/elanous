import { expect, test } from 'bun:test';
import { redOf, SCENES } from './GOAL-HQ-VIEW-NOT-HERE-PROOF.js';
for (const scene of SCENES) test(`HQ view: ${scene}`, async () => expect(await redOf(scene)).toBeNull());
