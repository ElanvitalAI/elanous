import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './actor-contract.js';
import type { SimWorldScenarioContext } from '../types.js';

test('ACTOR-CONTRACT exercises the ACP lifecycle, world judgment, state frames and ledger failure', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'desktop-tile-worker-'));
  try {
    const result = await simWorldScenarios[0]!.run({
      universeRoot,
      recorder: { event: (name: string, data: unknown) => console.log(name, JSON.stringify(data)) },
    } as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 15_000);
