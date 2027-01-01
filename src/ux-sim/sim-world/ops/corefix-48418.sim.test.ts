import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './corefix-48418.js';
import type { SimWorldScenarioContext } from '../types.js';

test('mixed completed and new repairs register the new PR and report only the conflict', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'request-cells-'));
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot } as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 15_000);
