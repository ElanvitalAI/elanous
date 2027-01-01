import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sharedRedNames } from './light-repair.js';
import { nodePlace } from './graph-nodes.js';
import { world } from '../../ux-sim/sim-world/fleet/repair-goals-go-to-subagents.js';
import { getTestStateRoot, setTestStateRoot } from '../../nexus/paths.js';
import { simWorldScenarios } from '../../ux-sim/sim-world/fleet/one-failure-in-many-prs-is-repaired-once-rest-c1.js';

test('shared failure scene restores an absent or existing state root', async () => {
  const root = mkdtempSync(join(tmpdir(), 'shared-red-restore-'));
  const previous = getTestStateRoot();
  try {
    for (const initial of [null, join(root, 'existing')]) {
      setTestStateRoot(initial);
      const scenario = simWorldScenarios[0]!;
      const ctx = { universeRoot: join(root, initial === null ? 'absent' : 'present'), recorder: { event() {} } } as unknown as Parameters<typeof scenario.run>[0];
      expect(await scenario.run(ctx)).toEqual({ ok: true });
      expect(getTestStateRoot()).toBe(initial ?? undefined);
    }
  } finally {
    setTestStateRoot(previous ?? null);
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);

test('placement observes a shared current-head name across unrelated pull requests', async () => {
  const root = mkdtempSync(join(tmpdir(), 'shared-red-placement-')), previous = getTestStateRoot();
  setTestStateRoot(join(root, 'test-state'));
  try {
    const w = await world(join(root, 'fleet'), {
      41: { branch: 'fleet/41', file: 'src/one.py' },
      42: { branch: 'fleet/42', file: 'src/two.py' },
      43: { branch: 'fleet/43', file: 'src/three.py' },
    });
    const heads = [w.tip('fleet/41'), w.tip('fleet/42'), w.tip('fleet/43')], d = w.deps();
    nodePlace({ ...d, ports: { ...d.ports, redHeads: () => new Map([41, 42, 43].map((pr, i) => [pr, { present: true, reds: [{ head: heads[i]!, at: 1, names: ['same failure'] }] }])) } });
    const observed = w.log().split('\n').filter(Boolean).map(line => JSON.parse(line)).find(row => row.kind === 'shared-red-names');
    expect(Object.values(observed?.changed ?? {})).toEqual(['41,42,43']);
  } finally { setTestStateRoot(previous ?? null); rmSync(root, { recursive: true, force: true }); }
}, 30_000);

test('only names on distinct present red heads are grouped', () => {
  const group = sharedRedNames(new Map([
    [41, { present: true, reds: [{ head: 'a', at: 1, names: ['same', 'same', 'only one', ''] }] }],
    [42, { present: true, reds: [{ head: 'b', at: 1, names: ['same'] }] }],
    [43, { present: true, reds: [{ head: 'c', at: 1, names: ['same', ''] }] }],
    [44, { present: false, reds: [{ head: 'old', at: 1, names: ['same'] }] }],
    [45, { present: true, reds: [{ head: 'new', at: 2, names: [] }, { head: 'old', at: 1, names: ['same'] }] }],
  ]));
  expect([...group]).toEqual([['same', [41, 42, 43]]]);
  expect([...sharedRedNames(new Map())]).toEqual([]);
});
