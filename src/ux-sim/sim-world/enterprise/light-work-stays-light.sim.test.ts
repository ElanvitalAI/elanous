import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './light-work-stays-light.js';
import type { SimWorldScenarioContext } from '../types.js';

test('LIGHT-WORK-STAYS-LIGHT', async () => {
  const root = mkdtempSync(join(tmpdir(), 'light-work-'));
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
