// Focused proof for DESIGN-ELEMENT-MENU-COMPONENT (BROWSER-PANE-PREEXISTING-RED-4): the real scene, two seeds, isolated universe.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './design-element-menu-component.js';
import type { SimWorldScenarioContext } from '../types.js';

test('DESIGN-ELEMENT-MENU-COMPONENT passes on two seeds', async () => {
  const root = mkdtempSync(join(tmpdir(), 'design-element-menu-component-'));
  try {
    expect(simWorldScenarios.map((s) => s.id)).toEqual(['DESIGN-ELEMENT-MENU-COMPONENT']);
    for (const seed of [1, 2]) {
      const ctx = { universeRoot: join(root, `seed-${seed}`), seed, recorder: { event: () => undefined } } as unknown as SimWorldScenarioContext;
      const result = await simWorldScenarios[0]!.run(ctx);
      expect(result, JSON.stringify(result)).toEqual({ ok: true });
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);
