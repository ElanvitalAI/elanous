import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './desktop-split-agent-pick.js';

test('DESKTOP-SPLIT-AGENT-PICK: 2×2 four bodies · max 4 · close middle · min size · restart · two projects · one picker (not installed · signed out · keys) · picked agent foreground', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'split-agent-pick-'));
  const events: Array<{ name: string; data: unknown }> = [];
  try {
    const outcome = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } } as never);
    expect(outcome).toEqual({ ok: true });
    expect(events.filter((e) => e.name === 'desktop.split-pick.check').length).toBe(10);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);
