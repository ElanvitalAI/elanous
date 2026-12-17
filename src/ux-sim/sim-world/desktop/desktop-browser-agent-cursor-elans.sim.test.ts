import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './desktop-browser-agent-cursor-elans.js';
import type { SimWorldScenarioContext } from '../types.js';

for (const scenario of simWorldScenarios) {
  test(scenario.id, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'desktop-browser-agent-cursor-elans-'));
    try {
      const ctx = { universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
      expect(await scenario.run(ctx)).toEqual({ ok: true });
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  }, 30_000); // the card-watch scenes wait out a real poll interval
}
