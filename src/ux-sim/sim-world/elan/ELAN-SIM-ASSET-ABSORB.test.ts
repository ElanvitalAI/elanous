import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('asset absorption scene is registered with its honest red expectation', async () => {
  const packFile = Bun.YAML.parse(readFileSync(join(SIM_WORLD_PACK_ROOT, 'packs/elan/ELAN-SIM-ASSET-ABSORB.yaml'), 'utf8'));
  expect(packFile).toEqual({ schema: 1, world: 'elan', scenarios: [{ id: 'ELAN-SIM-ASSET-ABSORB', module: 'src/ux-sim/sim-world/elan/ELAN-SIM-ASSET-ABSORB.ts' }] });
  const pack = loadSimWorldPack('elan', SIM_WORLD_PACK_ROOT);
  expect(pack.scenarios).toContainEqual({ id: 'ELAN-SIM-ASSET-ABSORB', module: 'src/ux-sim/sim-world/elan/ELAN-SIM-ASSET-ABSORB.ts' });
  const row = JSON.parse(readFileSync(join(SIM_WORLD_PACK_ROOT, 'expect/elan/ELAN-SIM-ASSET-ABSORB.json'), 'utf8'));
  expect(row.entries['elan/ELAN-SIM-ASSET-ABSORB']).toEqual({ expect: 'red', reason: 'The absorption ledger explicitly records the work as partial and incomplete.', redReason: 'asset absorption remains incomplete' });
  const root = mkdtempSync(join(tmpdir(), 'elan-absorb-'));
  try {
    const result = await runSimWorlds({ worldId: 'elan', only: 'ELAN-SIM-ASSET-ABSORB', engine: 'both', seed: 1, expectBaseFile: null, stateRoot: root, runId: 'proof', isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict, row.observedReason, row.diffFirstLine])).toEqual([
      ['legacy', 'fail', 'xfail', 'asset absorption remains incomplete', 'The asset absorption ledger is explicitly partial and incomplete.'],
      ['graph', 'fail', 'xfail', 'asset absorption remains incomplete', 'The asset absorption ledger is explicitly partial and incomplete.'],
    ]);
    for (const scenario of result.scenarios) {
      const events = readFileSync(join(scenario.dir, 'events.jsonl'), 'utf8').trim().split('\n')
        .map(line => JSON.parse(line) as { kind: string; data: unknown });
      expect(events.filter(event => event.kind.startsWith('asset-absorb.')).map(event => [event.kind, event.data])).toEqual([
        ['asset-absorb.brd', { verdict: 'pass', kind: 'rights-turn.observe', kpi: { name: 'ready_to_claim_per_hour', value: 11, ok: false }, actions: ['ask-dsp'], mail: ['DSP'] }],
        ['asset-absorb.disabled', { verdict: 'fail' }],
        ['asset-absorb.organ', { unknown: 'fail', verdict: 'pass', kind: 'elan-organ.observe', mail: ['1:BRD', '2:GATE-DESK', '3:GATE-DESK'] }],
      ]);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120000);
