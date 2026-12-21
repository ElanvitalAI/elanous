// Focused proof for SCENE-AUTHOR-4B630C00C698F8286A2D4254 (BROWSER-PANE-PREEXISTING-RED-4): the real entry point in
// supervisors/browser-pane-preexisting-red-4.ts, two seeds, isolated universe — the preexisting browser scenes
// (popout, design Pick, credential privacy, split policy) still hold together after the pane split.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './browser-pane-preexisting-red-4.js';
import type { SimWorldScenarioContext } from '../types.js';

test('BROWSER-PANE-PREEXISTING-RED-4 passes on two seeds', async () => {
  const root = mkdtempSync(join(tmpdir(), 'browser-pane-preexisting-'));
  try {
    expect(simWorldScenarios.map((s) => s.id)).toEqual(['BROWSER-PANE-PREEXISTING-RED-4']);
    for (const seed of [1, 2]) {
      const ctx = { universeRoot: join(root, `seed-${seed}`), seed, recorder: { event: () => undefined } } as unknown as SimWorldScenarioContext;
      const result = await simWorldScenarios[0]!.run(ctx);
      expect(result, JSON.stringify(result)).toEqual({ ok: true });
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 240000);
