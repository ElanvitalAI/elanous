import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios } from './remote-spawn-contract.js';
import type { SimWorldScenarioContext } from '../types.js';

test('gate-host pack executes the green remote spawn contract', async () => {
  const pack = parse(readFileSync('src/ux-sim/worlds/packs/gate-host/remote-spawn-contract.yaml', 'utf8')) as {
    world: string; scenarios: { id: string; module: string }[];
  };
  expect(pack.world).toBe('gate-host');
  expect(pack.scenarios).toEqual([{ id: 'REMOTE-SPAWN-CONTRACT', module: 'src/ux-sim/sim-world/gate-host/remote-spawn-contract.ts' }]);
  const table = JSON.parse(readFileSync('src/ux-sim/worlds/expect/gate-host/remote-spawn-contract.json', 'utf8')) as {
    entries: Record<string, { expect: string }>;
  };
  expect(table.entries['gate-host/REMOTE-SPAWN-CONTRACT']?.expect).toBe('green');
  expect(simWorldScenarios.map((scenario) => scenario.id)).toEqual(['REMOTE-SPAWN-CONTRACT']);
  const events: unknown[] = [];
  const ctx = { recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events).toEqual([
    { name: 'gate.remote.contract', data: { actual: 'placed:placed-host:3:0:done' } },
    { name: 'gate.remote.contract', data: { actual: 'unreachable:placed-host:7:1:' } },
    { name: 'gate.remote.contract', data: { actual: 'lost:placed-host:7:1:' } },
    { name: 'gate.remote.contract', data: { actual: 'oversized:placed-host:7:1:' } },
  ]);

  const root = mkdtempSync(join(tmpdir(), 'gate-host-sim-'));
  try {
    for (const seed of [1, 2, 3, 4, 5]) {
      const result = await runSimWorlds({
        worldId: 'gate-host', seed, engine: 'legacy', only: 'REMOTE-SPAWN-CONTRACT',
        expectBaseFile: null, stateRoot: root, runId: `contract-${seed}`, isolate: 'inline',
      });
      expect(result.ok).toBe(true);
      expect(result.scenarios).toHaveLength(1);
      expect(result.scenarios[0]).toMatchObject({ scenario: 'REMOTE-SPAWN-CONTRACT', expected: 'green', actual: 'pass', verdict: 'pass' });
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
