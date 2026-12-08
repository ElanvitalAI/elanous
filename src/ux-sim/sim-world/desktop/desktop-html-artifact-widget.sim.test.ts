import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './desktop-html-artifact-widget.js';

test('DESKTOP-HTML-ARTIFACT-WIDGET: sandboxed inline preview · open beside chat (own file → side panel · web page → side browser) · full screen · tool link → card', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'chat-html-'));
  const events: Array<{ name: string; data: unknown }> = [];
  try {
    const outcome = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } } as never);
    const checks = events.filter((e) => e.name === 'desktop.html-artifact.check');
    expect({ outcome, failed: checks.filter((c) => !(c.data as { ok: boolean }).ok) }).toEqual({ outcome: { ok: true }, failed: [] });
    expect(checks.length).toBe(8);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);
