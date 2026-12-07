import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { simWorldScenarios } from './desktop-pane-handoff.js';

test('DESKTOP-PANE-HANDOFF renders the message after the sender closes and exposes write and read failures', async () => {
  const universeRoot = mkdtempSync('/tmp/pane-handoff-');
  try {
    const result = await simWorldScenarios[0]!.run({
      universeRoot,
      recorder: { event: (name: string, data: unknown) => console.log(name, JSON.stringify(data)) },
    } as never);
    expect(result).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
