import { expect, test } from 'bun:test';
import { classLineCases, runClassLineCase } from './CLASS-CODE-USER-LINES-KEPT.js';

for (const [name, c] of Object.entries(classLineCases)) test(name, async () => { expect(await runClassLineCase(c)).toBeNull(); });
