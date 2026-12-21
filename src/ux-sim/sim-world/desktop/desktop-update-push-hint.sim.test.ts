import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './desktop-update-push-hint.js';

test('nine relay requests trigger one hint check and preserve the four-hour update', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'desktop-update-hint-'));
  const events: unknown[] = [];
  const recorder = {
    event(name: string, data: unknown) { events.push([name, data]); },
  } as unknown as SimWorldScenarioContext['recorder'];
  try {
    const result = await simWorldScenarios[0]!.run({
      world: 'desktop', scenarioId: 'DESKTOP-UPDATE-PUSH-HINT', engine: 'legacy', seed: 1,
      universeRoot, recorder, random: () => 0, device: () => { throw new Error('Unexpected device'); },
    });
    expect(result).toEqual({ ok: true });
    expect(events).toEqual([
      ['desktop.checks', { requests: 9, checks: [
        '2026-12-20T00:00:00.000Z', '2026-12-20T00:10:30.000Z', '2026-12-20T00:20:30.000Z',
        '2026-12-20T00:30:30.000Z', '2026-12-20T04:00:00.000Z',
      ] }],
      ['grant.versions', { summary: '2 seats · 1 on latest 0.4.22 · 1 behind' }],
    ]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
