import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './desktop-browser-agent-cursor.js';
import type { SimWorldScenarioContext } from '../types.js';

test('desktop-browser-agent-cursor scene', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'desktop-browser-agent-cursor-'));
  try {
    const ctx = { universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 20_000);
