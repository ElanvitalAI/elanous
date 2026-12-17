// Focused proof for VIEW-BROWSER-AGENT-TAB-PANE (VIEW-BROWSER-AGENT-TAB A2): the real scene, two seeds, isolated universe —
// the pane registers its actor, mirrors Take over and Done, gates on consent and stops from the inbox.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './VIEW-BROWSER-AGENT-TAB-PANE.js';
import type { SimWorldScenarioContext } from '../types.js';

test('VIEW-BROWSER-AGENT-TAB-PANE passes on two seeds', async () => {
  const root = mkdtempSync(join(tmpdir(), 'VIEW-BROWSER-AGENT-TAB-PANE-'));
  try {
    expect(simWorldScenarios.map((s) => s.id)).toEqual(['VIEW-BROWSER-AGENT-TAB-PANE']);
    for (const seed of [1, 2]) {
      const ctx = { universeRoot: join(root, `seed-${seed}`), seed, recorder: { event: () => undefined } } as unknown as SimWorldScenarioContext;
      const result = await simWorldScenarios[0]!.run(ctx);
      expect(result, JSON.stringify(result)).toEqual({ ok: true });
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);
