import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './desktop-firstrun-code-no-feedback.js';

test('DESKTOP-FIRSTRUN-CODE-NO-FEEDBACK scenes pass on the real first-run state machine and setup.html', async () => {
  const root = mkdtempSync(join(tmpdir(), 'firstrun-code-'));
  const events: Array<{ name: string; data: unknown }> = [];
  const recorder = { event(name: string, data: unknown) { events.push({ name, data }); } } as unknown as SimWorldScenarioContext['recorder'];
  try {
    for (const scenario of simWorldScenarios) {
      const res = await scenario.run({ world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot: root, random: () => 0,
        device: () => { throw new Error('no device'); }, recorder });
      expect(res).toEqual({ ok: true });
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
  expect(events.map((e) => (e.data as { mode: string }).mode)).toEqual(['list-blind', 'list-other', 'list-fails', 'list-stuck', 'practice', 'refused', 'offline', 'redeem-offline', 'race']);
});
