import { expect, test } from 'bun:test';
import { cases, exercise, expected } from './GOAL-WATCH-DISPATCHES-HEAL-AND-VERIFIES-PROOF.js';
for (const mode of cases) test('WATCH real entry: ' + mode, () => expect(exercise(mode)).toMatchObject(expected[mode]));
