import { expect, test } from 'bun:test';
import { CASE_NAMES, redOf } from './train-passed-over.js';
for (const name of CASE_NAMES) test(`train passed over: ${name}`, async () => { expect(await redOf(name)).toBeNull(); });
