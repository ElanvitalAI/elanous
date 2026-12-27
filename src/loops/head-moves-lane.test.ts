import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { admitLaneLaunch, loadRunTimeoutPolicy, type SlotHolder, type TriggerLane } from './trigger-launch.js';

test('the clock of the clashing pull requests starts while every think place is taken', () => {
  const root = join(import.meta.dir, '../..');
  const decl = parse(readFileSync(join(root, 'graphs/triggers/head-moves.yaml'), 'utf8')) as { graph: { id: string }; loop: { lane?: TriggerLane } };
  const policy = loadRunTimeoutPolicy(join(root, 'graphs/policies/trigger-registry.yaml'));
  const full: SlotHolder[] = Array.from({ length: policy.hqMax }, (_, i) => ({ graphId: `think-${i}`, live: true, lane: 'think' }));
  expect(admitLaneLaunch(policy, decl.graph.id, 'think', full).ok).toBe(false);
  expect(admitLaneLaunch(policy, decl.graph.id, decl.loop.lane ?? 'think', full).ok).toBe(true);
  // and the start gate, which is shed first under load, does not hold this lane
  expect(policy.reflex?.startRateExempt).toBe(true);
});
