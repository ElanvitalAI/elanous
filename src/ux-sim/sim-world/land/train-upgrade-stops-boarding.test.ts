import { expect, test } from 'bun:test';
import { CASES, redOf } from './train-upgrade-stops-boarding.js';

for (const name of CASES) test(`a new version and the boarding of the old one: ${name}`, async () => { expect(await redOf(name)).toBeNull(); });
