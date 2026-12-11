import { expect, test } from 'bun:test';
import { loadRepairPolicy, selectTargets } from '../../../kit/smart-merge/repair-lane.js';

test('duplicate snapshot entries cannot schedule the same PR twice', () => {
  const policy = loadRepairPolicy();
  expect(policy).not.toBeNull();
  const pr = { number: 42, head: 'head', branch: 'branch' };
  const result = selectTargets({ prs: [pr, pr], landRows: [], triage: [], repairRows: [], behind: () => policy!.staleBehind, policy: policy!, nowMs: 0 });
  expect(result.targets.map(t => t.pr)).toEqual([42]);
  expect(result.waiting).toBe(1);
});

test('distinct eligible PRs remain selectable and drafts remain excluded', () => {
  const policy = loadRepairPolicy()!;
  const prs = [
    { number: 42, head: 'a', branch: 'a' },
    { number: 43, head: 'b', branch: 'b' },
    { number: 44, head: 'c', branch: 'c', draft: true },
  ];
  const result = selectTargets({ prs, landRows: [], triage: [], repairRows: [], behind: () => policy.staleBehind, policy, nowMs: 0 });
  expect(result.targets.map(t => t.pr)).toEqual([42, 43]);
});
