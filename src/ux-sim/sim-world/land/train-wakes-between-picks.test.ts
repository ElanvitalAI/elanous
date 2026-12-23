import { expect, test } from 'bun:test';
import { CASE_NAMES, redOf } from './train-wakes-between-picks.js';
for (const name of CASE_NAMES) test(`train wakes: ${name}`, async () => { expect(await redOf(name)).toBeNull(); });
