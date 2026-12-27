import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './goal-security-fu-48698-proof.js';

test(simWorldScenarios[0]!.title, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'security-fu-48698-'));
  const events: Record<string, unknown>[] = [];
  try {
    const ctx = {
      universeRoot,
      seed: 1,
      recorder: { event: (_k: string, d: Record<string, unknown>) => events.push(d) },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events.length).toBe(1);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
