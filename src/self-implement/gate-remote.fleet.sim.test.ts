import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { runSimWorldPackInProcess } from '../ux-sim/sim-world/kernel.js';
import { simWorldScenarios } from '../ux-sim/sim-world/gate-host/fleet-placed-failures.js';
import type { SimWorldScenarioContext } from '../ux-sim/sim-world/types.js';

const REPO = resolve(import.meta.dir, '../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const SHARD_YAML = join(PACK_ROOT, 'packs/gate-host/fleet-placed-failures.yaml');
const SHARD_EXPECT = join(PACK_ROOT, 'expect/gate-host/fleet-placed-failures.json');
const SCENARIO_ID = 'FLEET-PLACED-FAILURES';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('FLEET-PLACED-FAILURES fleet gate-remote regression scene', () => {
  test('placed-run, unreachable-host fallback, mid-run loss, and oversized-output execute against live gate-remote entry points', async () => {
    const pack = parse(readFileSync(SHARD_YAML, 'utf8')) as { world: string; scenarios: { id: string; module: string }[] };
    expect(pack.world).toBe('gate-host');
    expect(pack.scenarios).toEqual([{ id: SCENARIO_ID, module: 'src/ux-sim/sim-world/gate-host/fleet-placed-failures.ts' }]);
    const table = JSON.parse(readFileSync(SHARD_EXPECT, 'utf8')) as { entries: Record<string, { expect: string }> };
    expect(table.entries[`gate-host/${SCENARIO_ID}`]?.expect).toBe('green');

    const events: unknown[] = [];
    const universeRoot = mkdtempSync(join(tmpdir(), 'fleet-gate-remote-'));
    temps.push(universeRoot);
    const ctx = {
      seed: 1,
      universeRoot,
      recorder: { event: (name: string, data: unknown) => events.push({ name, data }) },
    } as unknown as SimWorldScenarioContext;

    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toEqual([
      { name: 'gate.remote.fleet', data: { case: 'placed', host: 'fleet-host-a-1', tool: 'self-gate', rc: 0, localCalls: 0, outcome: 'ran' } },
      { name: 'gate.remote.fleet', data: { case: 'unreachable', host: 'fleet-host-b-1', tool: 'ci-typecheck-changed', rc: 7, localCalls: 1, outcome: 'infra', stage: 'ssh' } },
      { name: 'gate.remote.fleet', data: { case: 'lost', host: 'fleet-host-b-1', tool: 'ci-typecheck-changed', rc: 7, localCalls: 1, outcome: 'infra', stage: 'ssh-incomplete' } },
      { name: 'gate.remote.fleet', data: { case: 'oversized', host: 'fleet-host-a-1', tool: 'self-gate', rc: 1, localCalls: 0, outcome: 'infra', stage: 'ssh' } },
    ]);
  });

  for (const seed of [1, 2, 3, 4, 5]) { // 출처: CHILD-HARNESS-BATCH-REMOTE-SPAWN-7-2 5-seed sim requirement
    test(`seed ${seed} passes on legacy and graph engines`, async () => {
      const runDir = mkdtempSync(join(tmpdir(), `sim-fleet-placed-s${seed}-`));
      temps.push(runDir);
      const out = await runSimWorldPackInProcess({
        world: 'gate-host',
        packRoot: PACK_ROOT,
        only: SCENARIO_ID,
        seed,
        engine: 'both',
        expectFile: SHARD_EXPECT,
        expectBaseFile: null,
        runDir,
      });
      expect(out.rows.map((r) => `${r.engine}:${r.actual}:${r.verdict}`)).toEqual([
        'legacy:pass:pass',
        'graph:pass:pass',
      ]);
    });
  }
});
