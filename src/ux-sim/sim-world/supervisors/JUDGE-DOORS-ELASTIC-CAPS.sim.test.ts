import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { judgeWorld } from './dsp-tick-budget-resume.js';
import { fileMemory } from '../../../judge-butler/memory.js';

test('supervisors/JUDGE-DOORS-ELASTIC-CAPS runs through the graph and matches its shard', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'judge-caps-scene-'));
  try {
    const only = 'JUDGE-DOORS-ELASTIC-CAPS';
    const result = await runSimWorlds({ worldId: 'supervisors', engine: 'graph', seed: 1, only,
      stateRoot, runId: 'judge-elastic-caps', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(r => [r.scenario, r.verdict, r.diffFirstLine, r.observedReason])).toEqual([[only, 'pass', null, null]]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 120_000);

test('failed fresh facts keep the failure report compatible and a retry reports its sign budget', async () => {
  const world = judgeWorld({ cells: 1 });
  try {
    const freshFacts = world.ports.freshFacts;
    world.ports.freshFacts = () => { throw new Error('fresh facts unavailable'); };
    const failed = await world.tick();
    expect(failed.signed).toEqual([]);
    expect(Object.hasOwn(failed, 'signBudget')).toBe(false);
    expect(fileMemory(world.root).cases().some(c => c.kind === 'verify-failed' && c.why === 'fresh facts unavailable')).toBe(true);
    world.ports.freshFacts = freshFacts;
    const retried = await world.tick();
    expect(retried.signed).toEqual(['PS-1']);
    expect((retried as typeof retried & { signBudget: { cap: number } }).signBudget.cap).toBe(6);
  } finally { world.dispose(); }
}, 120_000);
