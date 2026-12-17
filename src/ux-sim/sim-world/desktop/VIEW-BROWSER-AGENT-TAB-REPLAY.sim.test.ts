// Focused proof for VIEW-BROWSER-AGENT-TAB-REPLAY (VIEW-BROWSER-AGENT-TAB A4): the real scene on two seeds, isolated universe —
// the chat browser widget resumes after a renderer restart from its last seen seq (no gap · no repeat · ended once · no secret).
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './VIEW-BROWSER-AGENT-TAB-REPLAY.js';
import type { SimWorldScenarioContext } from '../types.js';

test('VIEW-BROWSER-AGENT-TAB-REPLAY passes on two seeds', async () => {
  const root = mkdtempSync(join(tmpdir(), 'VIEW-BROWSER-AGENT-TAB-REPLAY-'));
  try {
    expect(simWorldScenarios.map((s) => s.id)).toEqual(['VIEW-BROWSER-AGENT-TAB-REPLAY']);
    for (const seed of [1, 2]) {
      const ctx = { universeRoot: join(root, `seed-${seed}`), seed, recorder: { event: () => undefined } } as unknown as SimWorldScenarioContext;
      const result = await simWorldScenarios[0]!.run(ctx);
      expect(result, JSON.stringify(result)).toEqual({ ok: true });
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);
