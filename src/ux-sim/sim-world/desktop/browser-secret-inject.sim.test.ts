// Focused proof for BROWSER-SECRET-INJECT (BROWSER-PANE-PREEXISTING-RED-4): the real scene, two seeds, isolated universe —
// fills both fields, never shows a value in results, logs or any view script, and scopes consent to the approved site.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './browser-secret-inject.js';
import type { SimWorldScenarioContext } from '../types.js';

test('BROWSER-SECRET-INJECT passes on two seeds', async () => {
  const root = mkdtempSync(join(tmpdir(), 'browser-secret-inject-'));
  try {
    expect(simWorldScenarios.map((s) => s.id)).toEqual(['BROWSER-SECRET-INJECT']);
    for (const seed of [1, 2]) {
      const ctx = { universeRoot: join(root, `seed-${seed}`), seed, recorder: { event: () => undefined } } as unknown as SimWorldScenarioContext;
      const result = await simWorldScenarios[0]!.run(ctx);
      expect(result, JSON.stringify(result)).toEqual({ ok: true });
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);
