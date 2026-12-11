// LOOP-AGENT-TICK-STALL-AUTOHEAL (12-11): the memory steward and the op pulse (throughput controller verdict rows) must take the
// reserve, not wait behind ordinary runs. Scene = the 12-10 night: the ordinary share full and a few supervisors running — both
// first attempts are admitted from the shipped policy (SUPERVISOR-RESERVE-RESHAPE: memory-steward = a derived tick · op-pulse = an
// exception until guardian declares missing_heartbeats).
import { expect, test } from 'bun:test';
import { admitLaneLaunch, loadRunTimeoutPolicy, type SlotHolder } from './trigger-launch.js';

const policy = loadRunTimeoutPolicy();
const ordinaryFull: SlotHolder[] = Array.from({ length: policy.hqMax - policy.reserve!.slots }, (_, i) => ({ graphId: `cron-short-${i}`, live: true }));
const someSupervisors: SlotHolder[] = ['train-manager-agent', 'review-loop-agent', 'guardian'].map(graphId => ({ graphId, live: true }));

test('memory-steward-agent and op-pulse are supervisor-reserve members in the shipped policy', () => {
  expect(policy.reserve?.graphs).toContain('memory-steward-agent');
  expect(policy.reserve?.graphs).toContain('op-pulse');
});

test('with the ordinary share full, their first attempts are admitted into the reserve (not «reached for ordinary runs»)', () => {
  const holders = [...ordinaryFull, ...someSupervisors];
  for (const id of ['memory-steward-agent', 'op-pulse']) expect(admitLaneLaunch(policy, id, 'think', holders, 1)).toEqual({ ok: true });
  // an ordinary graph is still refused at the same moment — the reserve stays its own share
  expect(admitLaneLaunch(policy, 'hand-converge-2', 'think', holders, 1).ok).toBe(false);
});

test('both admitted together, in either order — the first one holding a reserve slot does not lock out the second', () => {
  for (const [a, b] of [['memory-steward-agent', 'op-pulse'], ['op-pulse', 'memory-steward-agent']] as const) {
    const holders = [...ordinaryFull, ...someSupervisors];
    expect(admitLaneLaunch(policy, a, 'think', holders, 1)).toEqual({ ok: true });
    expect(admitLaneLaunch(policy, b, 'think', [...holders, { graphId: a, live: true }], 1)).toEqual({ ok: true });
  }
});
