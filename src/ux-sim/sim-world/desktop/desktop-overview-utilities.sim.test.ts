import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './desktop-overview-utilities.js';

test('DESKTOP-OVERVIEW-UTILITIES: Utilities after the Elans · setup step or Ready · added manifest shows · hidden stays hidden', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'overview-utilities-'));
  const events: Array<{ name: string; data: unknown }> = [];
  try {
    const outcome = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } } as never);
    expect(outcome).toEqual({ ok: true });
    expect(events.filter((e) => e.name === 'desktop.overview-utilities.check').length).toBe(5);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);
