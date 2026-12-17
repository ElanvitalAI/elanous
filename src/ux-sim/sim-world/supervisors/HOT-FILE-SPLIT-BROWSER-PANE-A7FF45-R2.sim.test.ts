// Focused proof for HOT-FILE-SPLIT-BROWSER-PANE-A7FF45-R2 (+ BROWSER-ASK-SUBJECT-MOVE): the real scene, two seeds, isolated
// universe — the split modules answer the toolbar, and «Ask about this» (page module) sends an origin-only chip, refuses a
// password page, tells the person to open a chat when none takes it, and sends nothing once the tab left the page.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './HOT-FILE-SPLIT-BROWSER-PANE-A7FF45-R2.js';
import type { SimWorldScenarioContext } from '../types.js';

test('HOT-FILE-SPLIT-BROWSER-PANE-A7FF45-R2 passes on two seeds', async () => {
  const root = mkdtempSync(join(tmpdir(), 'browser-pane-split-'));
  try {
    expect(simWorldScenarios.map((s) => s.id)).toEqual(['HOT-FILE-SPLIT-BROWSER-PANE-A7FF45-R2']);
    for (const seed of [1, 2]) {
      const ctx = { universeRoot: join(root, `seed-${seed}`), seed, recorder: { event: () => undefined } } as unknown as SimWorldScenarioContext;
      const result = await simWorldScenarios[0]!.run(ctx);
      expect(result, JSON.stringify(result)).toEqual({ ok: true });
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);
