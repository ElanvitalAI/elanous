import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './impl-supply-scale-out.js';

describe('ops/IMPL-SUPPLY-SCALE-OUT', () => {
  test('verifies >=20 concurrent capsules, 1 runner per cell, 0 DSP duplicates, release & headroom', async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'impl-supply-scale-out-'));
    const events: { type: string; payload: unknown }[] = [];
    try {
      const scenario = simWorldScenarios[0]!;
      const result = await scenario.run({
        universeRoot,
        seed: 1,
        recorder: {
          event: (type, payload) => {
            events.push({ type, payload });
          },
        } as Parameters<typeof scenario.run>[0]['recorder'],
      } as Parameters<typeof scenario.run>[0]);
      expect(result).toEqual({ ok: true });
      expect(events.length).toBe(1);
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  });
});
