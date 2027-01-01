import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

const id = 'HEAL-FIX-PR-INVENTORY-BELOW-TARGET-2612272233';
test('the merged inventory scene runs both definitions through the registered door', async () => {
  expect(Bun.YAML.parse(readFileSync('src/ux-sim/worlds/packs/supervisors/heal-fix-pr-inventory-below-target-2612272233.yaml', 'utf8'))).toEqual({
    schema: 1, world: 'supervisors', scenarios: [{ id, module: 'src/ux-sim/sim-world/supervisors/heal-fix-pr-inventory-below-target-2612272233.ts' }],
  });
  const table = JSON.parse(readFileSync('src/ux-sim/worlds/expect/supervisors/heal-fix-pr-inventory-below-target-2612272233.json', 'utf8'));
  expect(table.entries[`supervisors/${id}`].expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'inventory-merge-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: id, stateRoot: root, runId: 'inventory-merge', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', null, null], ['graph', 'pass', null, null],
    ]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);

test('both inventory replays leave their independent evidence', async () => {
  const root = mkdtempSync(join(tmpdir(), 'inventory-evidence-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'legacy', only: id, stateRoot: root, runId: 'evidence', expectBaseFile: null, isolate: 'inline' });
    expect(result.ok).toBe(true);
    const events = readFileSync(join(result.scenarios[0]!.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(events.filter(event => event.kind === 'inventory-wake-history').map(event => [event.data.repairFires, event.data.landFires, event.data.failures])).toEqual([[24, 8, []]]);
    expect(events.filter(event => event.kind === 'placement-after-wakes').map(event => [event.data.outcome, event.data.launched, event.data.held, event.data.expired])).toEqual([['placed', ['minih', 'aws2'], ['minih'], []]]);
    expect(events.filter(event => event.kind === 'pr-inventory-below-target.replay').map(event => [event.data.openPrs, event.data.inventoryWakeGraphs, event.data.heldHosts, event.data.heldHostsAfterExpiry])).toEqual([[1519, ['pr-triage', 'pr-triage'], ['minih'], []]]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);
