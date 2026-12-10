import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './desktop-app-keeps-desktop-layout.js';

test('DESKTOP-APP-KEEPS-DESKTOP-LAYOUT: the browser open never folds the app below the desktop breakpoint · narrow windows share', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'app-keeps-desktop-'));
  const events: Array<{ name: string; data: unknown }> = [];
  try {
    const outcome = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } } as never);
    expect(outcome).toEqual({ ok: true });
    expect(events.filter((e) => e.name === 'desktop.app-layout.check').length).toBe(8);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);
