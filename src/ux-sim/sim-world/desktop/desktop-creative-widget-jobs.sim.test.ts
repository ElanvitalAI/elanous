import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './desktop-creative-widget-jobs.js';

test('DESKTOP-CREATIVE-WIDGET-JOBS: queued/running/done + fail · cancel · progress back · many images · network drop', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'creative-jobs-'));
  const events: Array<{ name: string; data: unknown }> = [];
  try {
    const outcome = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } } as never);
    const checks = events.filter((e) => e.name === 'desktop.creative.check');
    expect({ outcome, failed: checks.filter((c) => !(c.data as { ok: boolean }).ok) }).toEqual({ outcome: { ok: true }, failed: [] });
    expect(checks.length).toBe(6);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);
