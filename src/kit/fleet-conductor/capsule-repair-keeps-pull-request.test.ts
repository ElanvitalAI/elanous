import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getTestStateRoot, setTestStateRoot } from '../../nexus/paths.js';
import { world } from '../../ux-sim/sim-world/fleet/repair-goals-go-to-subagents.js';

test('a capsule without a typecheck slot retains the repair target and seed', async () => {
  const root = mkdtempSync(join(tmpdir(), 'repair-target-'));
  const previous = getTestStateRoot();
  try {
  setTestStateRoot(join(root, 'state'));
  const w = await world(root, { 42: { branch: 'fleet/part-42' } });
  w.policy.yield.subagentCodeMax = 0;
  w.deps().ports.typecheckSlot = () => false;
  const [launch] = w.placed();
  const head = w.batches()[0]!.repairHeads!['LAND-REPAIR-42']!;
  expect(launch?.kind).toBe('child-harness');
  expect(launch?.env.ELANOUS_CAPSULE_SHIP).toBe('hq');
  expect(launch?.env).toMatchObject(w.policy.ship.noTypecheckEnv);
  expect(launch?.goals[0]?.gatewayRepair).toEqual({ pr: 42, branch: 'fleet/part-42', head });
  expect(launch?.env.ELANOUS_REPAIR_HEAD).toBe(head);
  expect(w.batches()[0]?.gatewayRepair).toEqual({ pr: 42, branch: 'fleet/part-42', head });
  } finally {
    setTestStateRoot(previous ?? null);
    rmSync(root, { recursive: true, force: true });
  }
});

test('a no-slot repair is not placed twice on the same host', async () => {
  const root = mkdtempSync(join(tmpdir(), 'repair-repeat-'));
  const previous = getTestStateRoot();
  try {
    setTestStateRoot(join(root, 'state'));
    const w = await world(root, { 42: { branch: 'fleet/part-42' } });
    w.policy.yield.subagentCodeMax = 0;
    w.deps().ports.typecheckSlot = () => false;
    expect(w.placed()).toHaveLength(1);
    expect(w.placed()).toHaveLength(0);
  } finally {
    setTestStateRoot(previous ?? null);
    rmSync(root, { recursive: true, force: true });
  }
});
