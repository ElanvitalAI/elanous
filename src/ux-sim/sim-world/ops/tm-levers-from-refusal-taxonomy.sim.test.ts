import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './tm-levers-from-refusal-taxonomy.js';

test('train adapt acts on each refusal cause or writes its Rx and records unmapped refusals', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'tm-adapt-'));
  try {
    const events = new Map<string, unknown>();
    const ctx = {
      universeRoot, scenarioId: 'TM-LEVERS-FROM-REFUSAL-TAXONOMY', seed: 1,
      recorder: { event: (kind: string, data: unknown) => events.set(kind, data) },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events.get('taxonomy.five')).toEqual({
      codes: ['train.check:red', 'train.conflict', 'no-receipt', 'win-real-machine-missing', 'tsc-timeout:no-free-slot'],
      levers: ['land-order-pin', 'land-repair-lane', 'land-stack-rebind'],
    });
    expect(events.has('taxonomy.rx')).toBe(true);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
