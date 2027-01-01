import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import { cutOf } from '../kit/fleet-conductor/cut-body.js';
import { conductorTestDir } from '../kit/fleet-conductor/conductor-test-dir.js';
import { loadFleetConductorPolicy, nodeAutopsy, readLedger, type ConductorPorts } from '../kit/fleet-conductor/graph-nodes.js';
import { failureHead, keepBothEnds } from './last-answer.js';

test('cut causes preserve distinct limits without inventing an unreadable cause', () => {
  expect(cutOf('agent exited with code 1: max turns')).toBe('max turns');
  expect(cutOf('continue cap 3 spent')).toBe('continuation cap');
  expect(cutOf('wallclock-cap: 90 min')).toBe('wallclock cap');
  expect(cutOf('goal timeout')).toBe('goal timeout');
  expect(cutOf('batch finished without an envelope for this goal')).toBe('unknown');
  expect(cutOf('blocked on access: permission denied')).toBeNull();
});

test('a long end of a body keeps the cause in front, so its work goes on', () => {
  const summary = `Error: agent exited with code 1: gave up with work left: C1: the button walks through all rows\n${'x '.repeat(900)}\nRED desktop/SCENE`;
  expect(cutOf(summary.slice(-600))).toBeNull();
  expect(cutOf(keepBothEnds(summary))).toBe('gave up');
  expect(keepBothEnds(summary)).toEndWith('RED desktop/SCENE');
  expect(keepBothEnds('short')).toBe('short');
});

test('the brain\'s own words never become the cause, wherever the cut falls', () => {
  for (const front of [10, 590, 595, 600, 700, 1500]) for (const words of [10, 590, 600, 1500]) {
    const summary = `${'f'.repeat(front)}\n[last-answer] ${'w'.repeat(words)} permission denied`;
    expect(failureHead(keepBothEnds(summary))).not.toContain('permission denied');
  }
});

test('a mission that gave up is followed by a child harness at most as often as the policy says, a repair is not', () => {
  const dir = conductorTestDir('mission-gave-up-'), policy = loadFleetConductorPolicy(), now = new Date('2026-12-27T01:00:00.000Z');
  const summary = keepBothEnds(`Error: agent exited with code 1: gave up with work left: C1: the page is missing\n${'x '.repeat(900)}`);
  const goal = (id: string, over: Record<string, unknown> = {}) => ({ id, version: '0.4.30', kind: 'implement', world: 'ops', priority: 'P0', title: 't', done: 'd', route: 'goal', why: 'w',
    status: 'autopsy', attempts: 0, at: now.toISOString(), triedHosts: [], batch: 'm', host: 'synthetic', summary, ...over }); // 출처: fresh ledger row, no attempt spent
  const batches = { m: { id: 'm', host: 'synthetic', goals: ['fresh', 'spent', 'LAND-REPAIR-1'], at: now.toISOString(), state: 'harvested', account: null, executionPath: 'mission' } };
  const cut = { cut: 'gave up', host: 'synthetic', head: 'not saved', brain: null };
  try {
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ batches, pregates: {}, goals: { fresh: goal('fresh'),
      spent: goal('spent', { cuts: Array.from({ length: policy.autopsy.takeoverMax! }, () => cut) }), 'LAND-REPAIR-1': goal('LAND-REPAIR-1', { kind: 'land-repair' }) } }));
    const d = { dir, now, runId: 'gave-up', policy, ports: {} as ConductorPorts };
    nodeAutopsy(d);
    const { goals } = readLedger(d);
    expect(goals.fresh).toMatchObject({ status: 'verified', childNext: true, isolationLevel: 'L3' });
    expect(goals.fresh!.cuts).toHaveLength(1);
    expect(goals.spent!.status).toBe('card');
    expect(goals['LAND-REPAIR-1']!.childNext).toBeUndefined();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
