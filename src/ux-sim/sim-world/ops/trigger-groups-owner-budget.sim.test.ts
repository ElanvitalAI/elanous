import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  claimLaunch, launchKeyOf, parseRunTimeoutPolicy, recentGroupStarts, triggerGroupOf, triggerGroupSummary,
} from '../../../loops/trigger-launch.js';
import { openTriggerRegistry, registerTrigger } from '../../../loops/trigger-registry.js';
import { runSimWorlds } from '../kernel.js';

test.each([['ops', 'TRIGGER-GROUPS-OWNER-BUDGET'], ['supervisors', 'GOAL-TRIGGER-START-RATE-SATURATED-PROOF']] as const)('%s/%s', async (worldId, only) => {
  const root = mkdtempSync(join(tmpdir(), 'sim-trigger-groups-'));
  try {
    const result = await runSimWorlds({
      worldId, seed: 1, engine: 'legacy', only,
      stateRoot: root, runId: 'trigger-groups', expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);

test('TRIGGER-GROUPS-OWNER-BUDGET: group of a trigger · summary rows · pack refuses a default at or over the ordinary share', () => {
  expect(triggerGroupOf({ owner: 'guardian' })).toBe('GUARDIAN');
  expect(triggerGroupOf({ owner: 'GUARDIAN', group: 'guardian-dr' })).toBe('GUARDIAN-DR');
  const text = readFileSync(resolve(import.meta.dir, '../../../../graphs/policies/trigger-registry.yaml'), 'utf8');
  const groups = parseRunTimeoutPolicy(text).startRate!.groups!;
  const rows = [
    ...Array.from({ length: groups.sizeWarn + 1 }, (_, i) => ({ graphId: `a-${i}`, owner: 'SIM-A', stage: 'live', lastStatus: i === 0 ? 'running' : i === 1 ? 'retry-wait' : i === 2 ? 'exception' : 'done' })),
    { graphId: 'b', owner: 'SIM-B', stage: 'live', lastStatus: null },
    { graphId: 'gone', owner: 'SIM-B', stage: 'retired', lastStatus: null },
  ];
  expect(triggerGroupSummary(rows, groups).map(g => [g.group, g.count, g.running, g.waiting, g.failed, g.budget, g.oversized])).toEqual([
    ['SIM-A', groups.sizeWarn + 1, 1, 1, 1, groups.defaultBudget, true],
    ['SIM-B', 1, 0, 0, 0, groups.defaultBudget, false],
  ]);
  const bad = text.replace(/(group_budget:\n(?:\s*#.*\n)*\s*default:) \d+/, '$1 6').replace('range: [1, 5]', 'range: [1, 8]');
  expect(() => parseRunTimeoutPolicy(bad)).toThrow('ordinary share');
});

test('TRIGGER-GROUPS-OWNER-BUDGET: the install that brings the group axis seeds the open window from the launch rows (not read as empty)', () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-trigger-groups-seed-'));
  try {
    const db = openTriggerRegistry(join(root, 'state'));
    const now = new Date();
    const at = new Date(now.getTime() - 10_000).toISOString(); // ten seconds ago — inside a 60-s window
    for (const graphId of ['seed-a', 'seed-reflex', 'seed-move', 'seed-gone']) {
      const decl = { graphId, file: `graphs/triggers/${graphId}.yaml`, owner: 'sim-seed', cron: '* * * * *', timeZone: 'UTC',
        goal: { kind: 'file-mtime' as const, path: `{stateRoot}/goals/${graphId}` }, goalDeadlineMin: 20, maxAttempts: 1, backoffSec: [30],
        cutoverAfter: 0, staleAfterMin: 20, ...(graphId === 'seed-reflex' ? { lane: 'reflex' as const } : {}) };
      if (graphId !== 'seed-gone') registerTrigger(db, decl, { now });
      const runId = launchKeyOf(graphId, at, 1);
      claimLaunch(db, { runId, graphId, window: at, attempt: 1, launchKey: runId, graphPath: join(root, `${graphId}.yaml`), startedAt: at, timeoutSec: 60, inputJson: '{}' });
      if (graphId === 'seed-move') registerTrigger(db, { ...decl, group: 'sim-moved' }, { now, update: true });
    }
    expect(() => db.transaction(() => { recentGroupStarts(db, now.getTime(), 60, 'SIM-SEED'); throw new Error('sim crash'); })()).toThrow('sim crash');
    expect(db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'graph_trigger_group_starts'").get()).toBeNull();
    // retry seeds once; a second read adds nothing — all four seeded (reflex · re-grouped · deleted too): the switch window can only be over-counted
    expect(recentGroupStarts(db, now.getTime(), 60, 'SIM-SEED')).toBe(4);
    expect(recentGroupStarts(db, now.getTime(), 60, 'SIM-SEED')).toBe(4);
    expect(recentGroupStarts(db, now.getTime(), 60, 'SIM-MOVED')).toBe(4);
    expect(recentGroupStarts(db, now.getTime(), 60, 'SIM-OTHER')).toBe(4);
    db.close();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
