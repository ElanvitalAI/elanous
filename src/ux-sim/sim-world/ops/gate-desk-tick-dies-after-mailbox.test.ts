import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './gate-desk-tick-dies-after-mailbox.js';
import type { SimWorldScenarioContext } from '../types.js';

test('the CLI tick door runs gate-desk clean and a v2 error tick still prints and exits 1', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'gate-desk-tick-dies-'));
  const events: Array<{ kind: string; data: Record<string, unknown> }> = [];
  const ctx = { universeRoot, recorder: { step() {}, event(kind: string, data: Record<string, unknown>) { events.push({ kind, data }); } } } as unknown as SimWorldScenarioContext;
  try {
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events.find(e => e.kind === 'gate-desk.cli-listed')?.data).toMatchObject({ thrown: null, codes: [], lanes: 1, level: 'live', deskPrinted: true });
    expect(events.find(e => e.kind === 'gate-desk.cli-v2')?.data).toMatchObject({ thrown: null, codes: [1] });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
