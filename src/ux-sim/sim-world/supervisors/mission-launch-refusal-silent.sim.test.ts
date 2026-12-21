import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './mission-launch-refusal-silent.js';

test('mission run separates refusals, launch JSON and advice at the CLI', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'mission-launch-'));
  const events: unknown[] = [];
  try {
    const ctx = { universeRoot, recorder: { event: (_: string, data: unknown) => events.push(data) } } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result, JSON.stringify(events)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 30_000);
