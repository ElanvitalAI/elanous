import { expect, test } from 'bun:test';
import { CASE_NAMES, redOf } from './land-overlap-asks-once.js';
for (const name of CASE_NAMES) test(`land overlap asks once: ${name}`, async () => { expect(await redOf(name)).toBeNull(); }, 60_000);
