import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { allocateSimIsolation, SIMKIT_ENV } from '../../simkit/isolation.js';
import { loadSimKitPolicy } from '../../simkit/policy.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './OPEN-FINDINGS-CLOSED-SCENE-WEBHOOK-START-EQUALS-THE-OTHERS.js';

const id = 'OPEN-FINDINGS-CLOSED-SCENE-WEBHOOK-START-EQUALS-THE-OTHERS';
for (const seed of [1, 2]) {
  test(`graph/${id} seed ${seed}`, async () => {
    const root = resolve(import.meta.dir, '../../../..');
    expect(readFileSync(join(root, `src/ux-sim/worlds/packs/graph/${id}.yaml`), 'utf8')).toContain(`id: ${id}`);
    const doc = JSON.parse(readFileSync(join(root, `src/ux-sim/worlds/expect/graph/${id}.json`), 'utf8'));
    expect(doc.entries[`graph/${id}`].expect).toBe('green');
    const universeRoot = mkdtempSync(join(tmpdir(), 'sim-webhook-parity-'));
    const previousBase = process.env[SIMKIT_ENV.portBase];
    const previousCount = process.env[SIMKIT_ENV.portCount];
    let isolation: Awaited<ReturnType<typeof allocateSimIsolation>> | undefined;
    try {
      isolation = await allocateSimIsolation(`webhook-parity-${process.pid}-${seed}`, universeRoot, loadSimKitPolicy().isolation);
      process.env[SIMKIT_ENV.portBase] = isolation.env()[SIMKIT_ENV.portBase];
      process.env[SIMKIT_ENV.portCount] = isolation.env()[SIMKIT_ENV.portCount];
      const ctx = { world: 'graph', scenarioId: id, seed, engine: 'graph', universeRoot,
        recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
      } as unknown as SimWorldScenarioContext;
      expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    } finally {
      isolation?.release();
      if (previousBase === undefined) delete process.env[SIMKIT_ENV.portBase];
      else process.env[SIMKIT_ENV.portBase] = previousBase;
      if (previousCount === undefined) delete process.env[SIMKIT_ENV.portCount];
      else process.env[SIMKIT_ENV.portCount] = previousCount;
      rmSync(universeRoot, { recursive: true, force: true });
    }
  }, 180_000);
}
