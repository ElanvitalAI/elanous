import { expect, test } from 'bun:test';
import { loadSpotCheckpointPolicy } from '../../worker/spot-checkpoint.js';
import type { RunReport } from '../../worker/run-report-outbox.js';
import { checkpointPass, emptyCheckpointState, type LedgerView } from './spot-checkpoint-hq.js';

test('characterization: notice checkpoints alone do not produce ending rows', () => {
  const policy = loadSpotCheckpointPolicy('graphs/policies/spot-checkpoint.yaml');
  const ledger: LedgerView = { batches: { b: { host: 'spot', state: 'placed', ship: true, goals: ['g1', 'g2'] } }, goals: {
    g1: { status: 'placed', host: 'spot', batch: 'b' }, g2: { status: 'placed', host: 'spot', batch: 'b' },
  } };
  const state = emptyCheckpointState();
  const refs = ['g1', 'g2'].map((goal, i) => ({ goal, head: `head${i}`, base: null, reason: 'interruption-notice' }));
  const result = checkpointPass({ ledger, state, policy: policy.hq, now: new Date('2026-12-27T00:00:00Z'),
    ports: { goingAway: () => true, fetchCheckpoints: () => ({ ok: true, refs }) } });
  expect(result.pulled).toEqual(['spot']);
  expect([state.goals.g1?.head, state.goals.g2?.head]).toEqual(['head0', 'head1']);
  // Product gap C1: HQ has both checkpoints but no corresponding ending rows.
  expect(state.endings ?? []).toEqual([]);
});

test('successful checkpoint pulls merge ending witnesses and repeated deliveries once', () => {
  const policy = loadSpotCheckpointPolicy('graphs/policies/spot-checkpoint.yaml');
  const ledger: LedgerView = { batches: { b: { host: 'server', state: 'placed', ship: true, goals: ['g'] } }, goals: { g: { status: 'placed', host: 'server', batch: 'b' } } };
  const state = emptyCheckpointState();
  const report = (source: RunReport['source']): RunReport => ({ version: 1, eventId: source, endingId: 'b/g#1', source, phase: 'end', status: 'done', at: '2026-12-27T00:00:00Z' });
  const pass = (minute: number, reports: RunReport[]) => checkpointPass({ ledger, state, policy: policy.hq, now: new Date(Date.UTC(2026, 11, 27, 0, minute)), ports: { goingAway: () => false, fetchCheckpoints: () => ({ ok: true, refs: [], reports }) } });
  pass(0, [report('run')]);
  pass(5, [report('run'), report('batch')]);
  expect(state.endings).toHaveLength(1);
  expect(state.endings![0]!.seenBy.sort()).toEqual(['hq', 'run', 'runner']);
  expect(state.endings![0]!.events).toHaveLength(2);
});

test('one pull preserves ending reports and broken checkpoint names together', () => {
  const policy = loadSpotCheckpointPolicy('graphs/policies/spot-checkpoint.yaml');
  const ledger: LedgerView = { batches: { b: { host: 'server', state: 'placed', ship: true, goals: ['g'] } }, goals: { g: { status: 'placed', host: 'server', batch: 'b' } } };
  const state = emptyCheckpointState();
  const report: RunReport = { version: 1, eventId: 'run', endingId: 'b/g#1', source: 'run', phase: 'end', status: 'done', at: '2026-12-27T00:00:00Z' };
  const broken = { ref: 'refs/spot/server/g', head: 'abc' };
  const result = checkpointPass({ ledger, state, policy: policy.hq, now: new Date('2026-12-27T00:00:00Z'),
    ports: { goingAway: () => false, fetchCheckpoints: () => ({ ok: true, refs: [], reports: [report], setAside: [broken] }) } });
  expect(state.endings?.[0]?.events).toEqual([report]);
  expect(state.endingAcks?.server).toEqual([report]);
  expect(result.events).toContainEqual({ kind: 'checkpoint-name-broken', host: 'server', ...broken });
});

test('a throwing pull does not stop the next server', () => {
  const policy = loadSpotCheckpointPolicy('graphs/policies/spot-checkpoint.yaml');
  const ledger: LedgerView = { batches: {
    a: { host: 'a', state: 'placed', ship: true, goals: [] },
    b: { host: 'b', state: 'placed', ship: true, goals: [] },
  }, goals: {} };
  const state = emptyCheckpointState();
  const result = checkpointPass({ ledger, state, policy: policy.hq, now: new Date('2026-12-27T00:00:00Z'),
    ports: { goingAway: () => false, fetchCheckpoints: host => {
      if (host === 'a') throw new Error('transport unavailable');
      return { ok: true, refs: [] };
    } } });
  expect(result.failed).toEqual(['a']);
  expect(result.pulled).toEqual(['b']);
  expect(state.hosts.a?.why).toContain('transport unavailable');
});

test('a conflicting reuse of an event id is never acknowledged as the original', () => {
  const policy = loadSpotCheckpointPolicy('graphs/policies/spot-checkpoint.yaml');
  const ledger: LedgerView = { batches: { b: { host: 'server', state: 'placed', ship: true, goals: ['g'] } }, goals: { g: { status: 'placed', host: 'server', batch: 'b' } } };
  const state = emptyCheckpointState();
  const original: RunReport = { version: 1, eventId: 'same', endingId: 'b/g#1', source: 'run', phase: 'end', status: 'done', at: '2026-12-27T00:00:00Z' };
  const pass = (minute: number, reports: RunReport[]) => checkpointPass({ ledger, state, policy: policy.hq, now: new Date(Date.UTC(2026, 11, 27, 0, minute)), ports: { goingAway: () => false, fetchCheckpoints: () => ({ ok: true, refs: [], reports }) } });
  pass(0, [original]);
  state.endingAcks = {};
  pass(5, [{ ...original, status: 'failed' }]);
  expect(state.endingAcks?.server ?? []).toEqual([]);
  expect(state.endings![0]!.differences).toEqual([{ eventId: 'same', status: 'failed' }]);
});
