// SIM pack runner — GUARDIAN-SPOT-WORKERS scenes (src/ux-sim/sim-world/fleet/guardian-spot-workers.ts) over the REAL graphs, each in
// its own universe · pack/expect registration. Literal expectations live in the scenes (OPS-RULES 11).
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { isInsideOpsRoot } from '../instance/test-write-guard';
import { spotWorkerScenarios } from '../ux-sim/sim-world/fleet/guardian-spot-workers';
import { simWorldScenarios } from '../ux-sim/sim-world/fleet/spot-onboard-spot-hosts';
import { simWorldScenarios as quarantineScenarios } from '../ux-sim/sim-world/fleet/spot-quarantine-autostop';
import type { SimWorldScenarioContext } from '../ux-sim/sim-world/types';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

for (const s of spotWorkerScenarios) {
  test(`${s.id} → green`, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'spot-sim-')); dirs.push(universeRoot);
    const ctx = { world: 'fleet', scenarioId: s.id, seed: 1, engine: 'graph', universeRoot, recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    expect(await s.run(ctx)).toEqual({ ok: true });
  }, 60_000);
}

test('pack yaml ⊕ expect fragment list every scene green', () => {
  const pack = parse(readFileSync('src/ux-sim/worlds/packs/fleet/guardian-spot-workers.yaml', 'utf8')) as { world: string; scenarios: { id: string; module: string }[] };
  expect(pack.world).toBe('fleet');
  expect(pack.scenarios.map(r => r.id)).toEqual(spotWorkerScenarios.map(s => s.id));
  const exp = JSON.parse(readFileSync('src/ux-sim/worlds/expect/fleet/guardian-spot-workers.json', 'utf8')) as { entries: Record<string, { expect: string }> };
  expect(Object.entries(exp.entries).map(([k, v]) => `${k}=${v.expect}`)).toEqual(spotWorkerScenarios.map(s => `fleet/${s.id}=green`));
});

for (const seed of [1, 2, 3]) {
  test(`SPOT-ONBOARD-SPOT-HOSTS seed ${seed}`, async () => {
    // Mission TMPDIR can be inside the operational tree, where the registry refuses test writes.
    const scratch = isInsideOpsRoot(tmpdir()) ? '/tmp' : tmpdir();
    const universeRoot = mkdtempSync(join(scratch, 'spot-onboard-sim-'));
    dirs.push(universeRoot);
    const ctx = { world: 'fleet', scenarioId: 'SPOT-ONBOARD-SPOT-HOSTS', seed, engine: 'graph',
      universeRoot, recorder: { event: () => {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  }, 90_000);
}

for (const seed of [1, 2, 3]) {
  test(`SPOT-QUARANTINE-AUTOSTOP seed ${seed}`, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'spot-quarantine-sim-'));
    dirs.push(universeRoot);
    const scenario = quarantineScenarios[0]!;
    const ctx = { world: 'fleet', scenarioId: scenario.id, seed, engine: 'graph', universeRoot } as SimWorldScenarioContext;
    expect(await scenario.run(ctx)).toEqual({ ok: true });
  });
}
