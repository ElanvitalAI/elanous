import { test, expect } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { opsNumber } from '../../../kit/ops-values/reader.js';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { simWorldScenarios } from './promise-kept-judge-via-fleet-body.js';
import { loadSimWorldPack } from '../pack-loader.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../world-registry.js';
import type { SimWorldScenarioContext } from '../types.js';

test('PROMISE-KEPT-JUDGE-VIA-FLEET-BODY (seeds 1–3; judge-butler demand, 80-cap fleet dispatch, and single writer)', async () => {
  const repoRoot = resolve(import.meta.dir, '../../../..');
  const packYaml = readFileSync(join(repoRoot, 'src/ux-sim/worlds/packs/fleet/promise-kept-judge-via-fleet-body.yaml'), 'utf8');
  expect(packYaml).toContain('id: PROMISE-KEPT-JUDGE-VIA-FLEET-BODY');
  const expectDoc = JSON.parse(readFileSync(join(repoRoot, 'src/ux-sim/worlds/expect/fleet/promise-kept-judge-via-fleet-body.json'), 'utf8')) as {
    entries?: Record<string, { expect?: string }>;
  };
  expect(expectDoc.entries?.['fleet/PROMISE-KEPT-JUDGE-VIA-FLEET-BODY']?.expect).toBe('green');
  const row = loadSimWorldPack('fleet', DEFAULT_SIM_WORLD_PACK_ROOT).scenarios.find(item => item.id === 'PROMISE-KEPT-JUDGE-VIA-FLEET-BODY');
  expect(row?.module).toBe('src/ux-sim/sim-world/fleet/promise-kept-judge-via-fleet-body.ts');
  const hostRoot = mkdtempSync(join(tmpdir(), 'judge-host-override-'));
  const previousState = process.env.ELANOUS_STATE_DIR;
  try {
    // source: #65710 — reproduce a host whose live override is below the shipped default.
    const override = await setOpsValue({ key: 'judge-butler-shards.yaml#body_max', value: '16', by: 'GUARDIAN', why: 'Test host override isolation' }, { stateRoot: hostRoot });
    expect(override.ok).toBe(true);
    process.env.ELANOUS_STATE_DIR = hostRoot;
    expect(opsNumber('judge-butler-shards.yaml#body_max')).toBe(16); // source: #65710
    for (const seed of [1, 2, 3]) {
      const root = mkdtempSync(join(tmpdir(), 'judge-via-fleet-body-'));
      try {
        expect(opsNumber('judge-butler-shards.yaml#body_max', root)).toBe(80); // source: graphs/policies/judge-butler-shards.yaml
        const ctx = { seed, universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
        const result = await simWorldScenarios[0]!.run(ctx);
        expect(result).toEqual({ ok: true });
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  } finally {
    if (previousState === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = previousState;
    rmSync(hostRoot, { recursive: true, force: true });
  }
}, 120_000);
