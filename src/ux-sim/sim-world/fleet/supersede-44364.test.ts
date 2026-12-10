import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './supersede-44364.js';

test('fleet CLI plan and spawn retain the starting version after current switches', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'supersede-44364-'));
  const events: unknown[] = [];
  try {
    const ctx = { universeRoot, recorder: { event: (_kind: string, data: unknown) => events.push(data) } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toHaveLength(1);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
