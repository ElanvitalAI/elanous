// Focused proof for the VIEW-BROWSER-AGENT-TAB spec scenes (A5 · #43725 over the real actor): every scene, two seeds.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './view-browser-agent-tab.js';
import type { SimWorldScenarioContext } from '../types.js';

test('the four spec scenes are registered', () => {
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['VIEW-BROWSER-AGENT-TAB-TAB', 'VIEW-BROWSER-AGENT-TAB-STALL', 'VIEW-BROWSER-AGENT-TAB-VIEWS', 'VIEW-BROWSER-AGENT-TAB-RESTART']);
});

for (const scenario of simWorldScenarios) {
  test(`${scenario.id} passes on two seeds`, async () => {
    const root = mkdtempSync(join(tmpdir(), `${scenario.id}-`));
    try {
      for (const seed of [1, 2]) {
        const ctx = { universeRoot: join(root, `seed-${seed}`), seed, recorder: { event: () => undefined } } as unknown as SimWorldScenarioContext;
        expect(await scenario.run(ctx)).toEqual({ ok: true });
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}
