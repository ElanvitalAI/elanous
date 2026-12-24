import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './SCENE-AUTHOR-C709EE7031B32EDAE9267D65.js';
import type { SimWorldScenarioContext } from '../types.js';

for (const engine of ['legacy', 'graph'] as const) {
  test(`author scene checks recovery outcomes with ${engine}`, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'scene-author-'));
    try {
      const result = await simWorldScenarios[0]!.run({ universeRoot, engine, recorder: { event() {} } } as unknown as SimWorldScenarioContext);
      expect(result).toEqual({ ok: true });
    } finally { rmSync(universeRoot, { recursive: true, force: true }); }
  });
}
