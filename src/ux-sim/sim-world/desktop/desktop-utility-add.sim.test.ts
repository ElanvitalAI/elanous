import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './desktop-utility-add.js';

test('DESKTOP-UTILITY-ADD: an added manifest is listed everywhere · unmet need = setup step · Notes reads a plain folder', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'utility-add-'));
  const events: Array<{ name: string; data: unknown }> = [];
  try {
    const outcome = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } } as never);
    expect(outcome).toEqual({ ok: true });
    expect(events.filter((e) => e.name === 'desktop.utility.check').length).toBe(3);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 30_000);
