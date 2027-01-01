import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-61705-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';

test('both stale council incident replays run in isolated universes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-61705-'));
  const events: string[] = [];
  try {
    const ctx = { universeRoot: root, recorder: { event: (name: string) => events.push(name) } } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result).toEqual({ ok: true });
    expect(events.filter(name => name === 'watch-3')).toHaveLength(2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);
