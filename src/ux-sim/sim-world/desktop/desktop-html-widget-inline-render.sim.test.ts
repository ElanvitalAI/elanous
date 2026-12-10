import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './desktop-html-widget-inline-render.js';

test('DESKTOP-HTML-WIDGET-INLINE-RENDER: srcdoc · auto height · snapshot fallback · web page framed · under the answer · daemon snapshot', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'chat-html-inline-'));
  const events: Array<{ name: string; data: unknown }> = [];
  try {
    const outcome = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } } as never);
    const checks = events.filter((e) => e.name === 'desktop.html-inline.check');
    expect({ outcome, failed: checks.filter((c) => !(c.data as { ok: boolean }).ok) }).toEqual({ outcome: { ok: true }, failed: [] });
    expect(checks.length).toBe(20);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);
