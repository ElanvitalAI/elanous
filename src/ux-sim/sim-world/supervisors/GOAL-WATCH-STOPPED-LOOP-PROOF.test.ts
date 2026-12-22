import { expect, test } from 'bun:test';
import { redOf, SCENES } from './GOAL-WATCH-STOPPED-LOOP-PROOF.js';
for (const scene of SCENES) test(`watch and stopped loop: ${scene}`, () => expect(redOf(scene)).toBeNull(), 60_000);
