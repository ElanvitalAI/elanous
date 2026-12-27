import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './LAND-REPAIR-52672-REST-REMAINING.js';
import type { SimWorldScenario } from '../types.js';

test('prior PR book proof and same-head landing decisions', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-52672-'));
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot: root } as Parameters<SimWorldScenario['run']>[0]);
    expect(result).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
