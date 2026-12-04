import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './desktop-copilot-folder-pick.js';

test('DESKTOP-COPILOT-FOLDER-PICK: native dialog in the desktop window · cancel · tab has none · Windows paths read as WSL sees them', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'copilot-folder-pick-'));
  const events: Array<{ name: string; data: unknown }> = [];
  try {
    const outcome = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } } as never);
    expect(outcome).toEqual({ ok: true });
    expect(events.filter((e) => e.name === 'desktop.copilot-folder-pick.check').length).toBe(4);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);
