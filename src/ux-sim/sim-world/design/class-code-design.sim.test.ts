import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './class-code-design.js';

test('a class code alone draws a board from one line and changes it by words', async () => {
  for (const seed of [0, 1, 2]) {
    const universeRoot = mkdtempSync(join(tmpdir(), 'class-code-design-'));
    try { expect(await simWorldScenarios[0]!.run({ universeRoot, seed, recorder: { event() {} } } as never)).toEqual({ ok: true }); }
    finally { rmSync(universeRoot, { recursive: true, force: true }); }
  }
}, 60000);
