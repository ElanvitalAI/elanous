import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './desktop-copilot-view.js';

test('DESKTOP-COPILOT-VIEW: goal box → daemon door → real conductor → done-when · plan · interactions · results · one card · done · honest without the door', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'copilot-view-'));
  const events: Array<{ name: string; data: unknown }> = [];
  try {
    const outcome = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } } as never);
    expect(outcome).toEqual({ ok: true });
    expect(events.filter((e) => e.name === 'desktop.copilot.check').length).toBe(8);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);
