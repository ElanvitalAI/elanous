import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './ops-value-reach-check-rest-remaining-rest-c1.js';

test('C1 partial scene exercises the real reach checker and launch propagation', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'ops-reach-c1-'));
  try {
    const events: string[] = [];
    expect(await simWorldScenarios[0]!.run({ universeRoot, recorder: { event(name: string) { events.push(name); } } } as never)).toEqual({ ok: true });
    expect(events).toEqual(['unclassified-remote-read-refused']);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
