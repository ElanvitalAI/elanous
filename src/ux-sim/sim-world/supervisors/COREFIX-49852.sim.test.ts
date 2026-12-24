import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './COREFIX-49852.js';
import type { SimWorldScenarioContext } from '../types.js';

test('duplicate evidence retains the oldest age and cap', async () => {
  const root = mkdtempSync(join(tmpdir(), 'corefix-49852-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot: root } as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
