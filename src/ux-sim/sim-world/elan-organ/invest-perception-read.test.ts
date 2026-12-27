import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './invest-perception-read.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('elan-organ/INVEST-PERCEPTION-READ', () => {
  test('runs INVEST-PERCEPTION-READ scene in isolated test universe with 3 fresh invest signals, 1 stale, missing-ledger reason, E1 malformed input, and 0 trade calls', async () => {
    const root = mkdtempSync(join(tmpdir(), 'invest-perception-scene-'));
    tempDirs.push(root);
    const events: Array<{ name: string; data: unknown }> = [];
    const scene = simWorldScenarios.find(row => row.id === 'INVEST-PERCEPTION-READ');
    expect(scene).toBeDefined();
    const outcome = await scene!.run({
      world: 'elan-organ',
      scenarioId: 'INVEST-PERCEPTION-READ',
      seed: 1,
      engine: 'legacy',
      universeRoot: root,
      random: () => 0.5,
      device: () => {
        throw new Error('no devices');
      },
      recorder: {
        event: (name: string, data?: Readonly<Record<string, unknown>>) => events.push({ name, data }),
      } as never,
      readProduct: () => { throw new Error('Unexpected product read'); },
    });
    expect(outcome).toEqual({ ok: true });
    expect(events).toEqual([
      {
        name: 'invest.perception.read',
        data: {
          freshCount: 3,
          staleCount: 1,
          missingStatus: 'missing-ledger',
          malformedStatus: 'invalid-input',
          tradeCalls: 0,
        },
      },
    ]);
  });
});
