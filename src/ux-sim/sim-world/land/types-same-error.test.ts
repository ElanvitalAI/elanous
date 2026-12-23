import { expect, test } from 'bun:test';
import { CASE_NAMES, redOf } from './types-same-error.js';

for (const name of CASE_NAMES) test(`an error main has is not new: ${name}`, () => { expect(redOf(name)).toBeNull(); });
