// Focused proof for VIEW-BROWSER-AGENT-TAB-ACTOR (VIEW-BROWSER-AGENT-TAB A1): the real scene, two seeds, isolated universe —
// ordered replay, Take over and consent hold progress, a stall stops the session, turns its row off and hands over once.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './VIEW-BROWSER-AGENT-TAB-ACTOR.js';
import type { SimWorldScenarioContext } from '../types.js';

test('VIEW-BROWSER-AGENT-TAB-ACTOR passes on two seeds', async () => {
  const root = mkdtempSync(join(tmpdir(), 'VIEW-BROWSER-AGENT-TAB-ACTOR-'));
  try {
    expect(simWorldScenarios.map((s) => s.id)).toEqual(['VIEW-BROWSER-AGENT-TAB-ACTOR']);
    for (const seed of [1, 2]) {
      const ctx = { universeRoot: join(root, `seed-${seed}`), seed, recorder: { event: () => undefined } } as unknown as SimWorldScenarioContext;
      const result = await simWorldScenarios[0]!.run(ctx);
      expect(result, JSON.stringify(result)).toEqual({ ok: true });
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);
